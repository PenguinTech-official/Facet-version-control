/**
 * Runs 7-Zip (compiled to WebAssembly) in its own utility process, so a big archive never freezes a window.
 * The main process sends one command at a time; Windows paths in the arguments are mapped onto the
 * real disk through Emscripten's NODEFS.
 */
import { parse, resolve } from 'node:path'
import type { SevenZipModule } from '7z-wasm'

/** A plain argument, or a Windows path (with an optional prefix such as "-o"). */
export type WorkerArg = string | { p: string; prefix?: string }

/**
 * A made-up folder for adding files to an archive: 7-Zip stores the paths it is given, relative to where it
 * runs. Each link puts a real file or folder at `to` (a path inside the archive, "/"-separated) under any name;
 * dirs become empty folders. The job runs in the stage (cwd is ignored).
 */
export interface Stage {
  links: { from: string; to: string }[]
  dirs: string[]
}

export interface WorkerRequest {
  id: number
  args: WorkerArg[]
  /** Folder 7-Zip runs in (relative names in args are resolved from here). */
  cwd?: string
  stage?: Stage
  /** Send progress messages (needs -bsp1 in args). */
  progress?: boolean
}

export type WorkerMessage =
  | { id: number; type: 'progress'; percent: number }
  | { id: number; type: 'done'; stdout: string; stderr: string; crashed: boolean }

const MAX_OUTPUT = 256 * 1024 * 1024

let sz: SevenZip | null = null
let stdout: number[] = []
let stderr: number[] = []
let onProgress: ((percent: number) => void) | null = null
let progressLine = ''

type SevenZip = SevenZipModule & {
  FS: SevenZipModule['FS'] & {
    chmod(path: string, mode: number, dontFollow?: boolean): void
    ignorePermissions: boolean
    symlink(target: string, path: string): void
    unmount(point: string): void
    lstat(path: string): unknown
    isDir(mode: number): boolean
  }
}

async function load(): Promise<SevenZip> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const factory = require('7z-wasm') as (opts: object) => Promise<SevenZip>
  const m = await factory({
    stdin: () => null, // never wait for input (password prompts fail instead)
    stdout: (c: number | null) => {
      if (c === null) return
      if (onProgress) {
        // Progress is " 45%" followed by backspaces.
        if (c === 8 || c === 13 || c === 10) {
          const hit = /(\d{1,3})%/.exec(progressLine)
          if (hit) onProgress(Math.min(100, Number(hit[1])))
          progressLine = ''
        } else progressLine += String.fromCharCode(c)
        return
      }
      if (stdout.length < MAX_OUTPUT) stdout.push(c)
    },
    stderr: (c: number | null) => {
      if (c !== null && stderr.length < 64 * 1024) stderr.push(c)
    },
    quit: () => undefined
  })
  // 7-Zip sets mode 000 on some extracted entries (tar), which would lock us out of sub-folders.
  const chmod = m.FS.chmod.bind(m.FS)
  m.FS.chmod = (path, mode, dontFollow) => {
    if (mode) chmod(path, mode, dontFollow)
  }
  // Emscripten checks Unix permissions itself, from Node's stat. Windows marks Desktop, Documents, Downloads
  // (any customised folder) read-only, which Node reports as mode 444, so every write there failed with
  // "Permission denied". Windows ignores that flag on folders; let the real file system decide instead.
  m.FS.ignorePermissions = true
  mounts.clear()
  return m
}

/** Drive or share root (lower case) -> mount point inside the WASM file system. */
const mounts = new Map<string, string>()
let mountCount = 0

function toWasmPath(m: SevenZip, hostPath: string): string {
  const abs = resolve(hostPath)
  const root = parse(abs).root // "C:\" or "\\server\share\"
  const key = root.toLowerCase()
  let point = mounts.get(key)
  if (!point) {
    point = `/m${mountCount++}`
    m.FS.mkdir(point)
    m.FS.mount(m.NODEFS, { root }, point)
    mounts.set(key, point)
  }
  const rest = abs.slice(root.length).split('\\').join('/')
  return rest ? `${point}/${rest}` : point
}

const STAGE = '/stage'

function mkdirs(m: SevenZip, path: string): void {
  let cur = ''
  for (const part of path.split('/').filter(Boolean)) {
    cur += '/' + part
    try {
      m.FS.mkdir(cur)
    } catch {
      /* exists */
    }
  }
}

/** Builds the stage; returns the mount points to remove afterwards. */
function buildStage(m: SevenZip, stage: Stage): string[] {
  const sources = new Map<string, string>() // host folder (lower case) -> mount point
  mkdirs(m, STAGE)
  for (const d of stage.dirs) mkdirs(m, `${STAGE}/${d}`)
  for (const { from, to } of stage.links) {
    const abs = resolve(from)
    const { dir, base } = parse(abs)
    let point = sources.get(dir.toLowerCase())
    if (!point) {
      point = `/src${sources.size}`
      m.FS.mkdir(point)
      m.FS.mount(m.NODEFS, { root: dir }, point)
      sources.set(dir.toLowerCase(), point)
    }
    const target = `${STAGE}/${to}`
    mkdirs(m, target.slice(0, target.lastIndexOf('/')))
    m.FS.symlink(`${point}/${base}`, target)
  }
  return [...sources.values()]
}

/** Removes the stage without following its links into the real disk. */
function clearStage(m: SevenZip, points: string[]): void {
  for (const p of points) {
    try {
      m.FS.unmount(p)
      m.FS.rmdir(p)
    } catch {
      /* gone */
    }
  }
  const remove = (path: string): void => {
    for (const name of m.FS.readdir(path) as string[]) {
      if (name === '.' || name === '..') continue
      const child = `${path}/${name}`
      const st = m.FS.lstat(child) as { mode: number }
      if (m.FS.isDir(st.mode)) {
        remove(child)
        m.FS.rmdir(child)
      } else m.FS.unlink(child)
    }
  }
  try {
    remove(STAGE)
  } catch {
    /* nothing there */
  }
}

async function handle(req: WorkerRequest): Promise<void> {
  sz ??= await load()
  const m = sz
  stdout = []
  stderr = []
  progressLine = ''
  let last = -1
  onProgress = req.progress
    ? (p) => {
        if (p === last) return
        last = p
        process.parentPort.postMessage({ id: req.id, type: 'progress', percent: p } satisfies WorkerMessage)
      }
    : null
  let crashed = false
  let points: string[] = []
  try {
    const args = req.args.map((a) => (typeof a === 'string' ? a : (a.prefix ?? '') + toWasmPath(m, a.p)))
    if (req.stage) points = buildStage(m, req.stage)
    m.FS.chdir(req.stage ? STAGE : req.cwd ? toWasmPath(m, req.cwd) : '/')
    m.callMain(args)
  } catch (err) {
    // Uncaught C++ exceptions come out as raw numbers and may leave 7-Zip in a bad state: start fresh next time.
    crashed = true
    sz = null
    if (typeof err !== 'number' && !(err as { status?: number })?.status) stderr.push(...Buffer.from(String(err)))
  }
  if (sz) {
    m.FS.chdir('/')
    if (req.stage) clearStage(m, points)
    // Emscripten caches what it has seen of the disk; files changed by others between jobs would look stale
    // (a deleted and re-made folder failed with "No such file"). Detach the drives so the next job looks afresh.
    for (const point of mounts.values()) {
      try {
        m.FS.unmount(point)
        m.FS.rmdir(point)
      } catch {
        /* busy or gone */
      }
    }
    mounts.clear()
  }
  onProgress = null
  process.parentPort.postMessage({
    id: req.id,
    type: 'done',
    stdout: Buffer.from(stdout).toString('utf8'),
    stderr: Buffer.from(stderr).toString('utf8'),
    crashed
  } satisfies WorkerMessage)
}

// One job at a time: 7-Zip runs synchronously, so queue the rest.
let chain = Promise.resolve()
process.parentPort.on('message', (e: { data: WorkerRequest }) => {
  chain = chain.then(() => handle(e.data)).catch(() => undefined)
})
