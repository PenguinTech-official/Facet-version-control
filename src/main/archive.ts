import { app, ipcMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { basename, dirname, join, parse, resolve } from 'node:path'
import { ARCHIVE_IPC, COMPOUND_TAR, EDITABLE_EXTS, FORMATS, isArchiveName, type ArchiveProgress, type CreateOptions } from '@shared/archive'
import type { FileEntry, ListResult, OpResult } from '@shared/fs'
import type { Stage, WorkerArg, WorkerMessage, WorkerRequest } from './archiveWorker'
import workerPath from './archiveWorker?modulePath'
import { startJob, type Job as PanelJob } from './jobs'
import { createRar, findRar } from './winrar'
import { markOf, markTree } from './webMark'
import { uniqueName, uniqueTarget, validName } from './paths'

/**
 * Archives in Zyvera. A path inside an archive looks like any other path ("D:\x.zip\folder\file.txt"):
 * the part up to the archive file is real, the rest is looked up in the archive's index.
 * 7-Zip itself runs in a utility process (archiveWorker.ts).
 */

// ---------- the 7-Zip process ----------

type Done = Extract<WorkerMessage, { type: 'done' }>

interface Job {
  resolve(r: Done): void
  reject(e: Error): void
  sender?: WebContents
  label?: string
  /** Its row in the window's progress panel. */
  panel?: PanelJob
}

let child: UtilityProcess | null = null
const jobs = new Map<number, Job>()
let nextJob = 1
/** Set while the user's Cancel kills the process, so the jobs fail with "Cancelled." */
let cancelling = false

function worker(): UtilityProcess {
  if (child) return child
  const c = utilityProcess.fork(workerPath, [], { serviceName: 'Facet archives' })
  c.on('message', (msg: WorkerMessage) => {
    const job = jobs.get(msg.id)
    if (!job) return
    if (msg.type === 'progress') {
      if (job.sender && !job.sender.isDestroyed() && job.label) job.sender.send(ARCHIVE_IPC.progress, { label: job.label, percent: msg.percent } satisfies ArchiveProgress)
      job.panel?.progress({ done: msg.percent, total: 100 })
      return
    }
    jobs.delete(msg.id)
    if (job.panel) {
      const err = msg.crashed ? 'The archive tool stopped unexpectedly.' : /^ERROR: (.+)$/m.exec(msg.stderr)?.[1]
      if (err) job.panel.fail(new Error(err))
      else job.panel.finish()
    }
    job.resolve(msg)
  })
  c.on('exit', () => {
    if (child === c) child = null
    for (const job of jobs.values()) {
      job.panel?.fail(new Error('The archive tool stopped unexpectedly.'))
      job.reject(new Error(cancelling ? 'Cancelled.' : 'The archive tool stopped unexpectedly.'))
    }
    jobs.clear()
    cancelling = false
  })
  child = c
  return c
}

interface RunOpts {
  cwd?: string
  sender?: WebContents
  /** Shows progress in the window under this label (the args need -bsp1). */
  label?: string
  stage?: Stage
}

function run(args: WorkerArg[], opts: RunOpts = {}): Promise<Done> {
  return new Promise((resolve, reject) => {
    const id = nextJob++
    let panel: PanelJob | undefined
    if (opts.sender && opts.label) {
      // The archive is the first path in the arguments: "Compressing photos.7z", "Extracting backup.zip".
      const first = args.find((a): a is { p: string } => typeof a === 'object' && a !== null && 'p' in a)
      panel = startJob(opts.sender, 'archive', `${opts.label} ${first ? basename(first.p) : ''}`.trim(), { unit: 'percent', canPause: false })
      panel.onCancel = cancelAll
    }
    jobs.set(id, { resolve, reject, sender: opts.sender, label: opts.label, panel })
    worker().postMessage({ id, args, cwd: opts.cwd, stage: opts.stage, progress: !!opts.label } satisfies WorkerRequest)
  })
}

/** Stops whatever 7-Zip is doing (every job fails with "Cancelled."). */
function cancelAll(): void {
  if (!child) return
  cancelling = true
  child.kill()
}

// ---------- passwords ----------

/** Passwords the user gave this session, by archive (lower case). Never written to disk. */
const passwords = new Map<string, string>()
const pwKey = (archive: string): string => resolve(archive).toLowerCase()

// 7-Zip would ask for a password on stdin; giving it a wrong one makes protected archives fail instead.
const NO_PASSWORD = '-pfacet-no-password'
/** For reading: the user's password, or one that makes protected archives fail. */
const readPw = (archive: string): string => {
  const pw = passwords.get(pwKey(archive))
  return pw === undefined ? NO_PASSWORD : `-p${pw}`
}
/** For writing: only a real password (a made-up one would encrypt the new files with it). */
const writePw = (archive: string): string[] => {
  const pw = passwords.get(pwKey(archive))
  return pw === undefined ? [] : [`-p${pw}`]
}

/** The archive needs (another) password. */
class PasswordError extends Error {
  constructor(readonly archive: string) {
    super(passwords.has(pwKey(archive)) ? "That password isn't right." : 'This archive is password-protected.')
  }
}

// ---------- errors ----------

/** A readable error from 7-Zip's output, or null if it worked. */
function errorOf(r: Done, archive?: string): string | null {
  const t = r.stderr
  if (/Wrong password|Can ?not open encrypted archive/i.test(t)) {
    if (archive) throw new PasswordError(archive)
    return 'This archive is password-protected.'
  }
  // Emscripten uses WASI error numbers: 51 ENOSPC, 2 EACCES, 63 EPERM, 44 ENOENT.
  if (/errno=51\b|No space left/i.test(t)) return "There isn't enough free space on the drive."
  if (/errno=(2|63)\b|Permission denied|Operation not permitted/i.test(t)) return "You don't have permission to write there."
  if (/errno=44\b|No such file/i.test(t)) return "A file couldn't be found. Was it moved or deleted?"
  if (/Can ?not open (the )?file as archive|is not archive/i.test(t)) return "This file isn't an archive Zyvera can read, or it's damaged."
  if (/Unsupported (Method|compression)/i.test(t)) return "This archive uses a compression method Zyvera can't read."
  if (/Data Error|CRC Failed|Headers Error|Unexpected end|There are data after the end/i.test(t)) return 'This archive is damaged.'
  if (/can ?not update|Not implemented/i.test(t)) return "Zyvera can't change this kind of archive."
  const line = t.split('\n').find((l) => /ERROR/.test(l))
  if (line) return line.replace(/^.*?ERROR:?\s*/, '').trim() || 'The archive tool reported an error.'
  if (r.crashed) return "Zyvera couldn't read this archive. It may be damaged or password-protected."
  return null
}

function check(r: Done, archive?: string): void {
  const err = errorOf(r, archive)
  if (err) throw new Error(err)
}

/** Like check, for jobs that write into `dest`: a full disk makes 7-Zip stop without a message. */
async function checkWrite(r: Done, dest: string, archive?: string): Promise<void> {
  if (r.crashed && !r.stderr.trim()) {
    const s = await statfs(dest).catch(() => null)
    if (s && s.bavail * s.bsize < 256 * 1024 * 1024) throw new Error("There isn't enough free space on the drive.")
  }
  check(r, archive)
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

// ---------- temporary files ----------

/** Files opened from archives and decompressed .tar.gz files live here; anything older than a day is removed at startup. */
let tempDir = ''
const tempRoot = (): string => {
  if (!tempDir) {
    // Windows may report the short 8.3 form (C:\Users\PENGUI~1\...), which would show in Zyvera's address bar.
    let base = app.getPath('temp')
    try {
      base = realpathSync.native(base)
    } catch {
      /* keep it */
    }
    tempDir = join(base, 'Facet', 'archives')
  }
  return tempDir
}
const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16)

async function cleanTemp(): Promise<void> {
  const root = tempRoot()
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return
  }
  const dayAgo = Date.now() - 24 * 3600 * 1000
  for (const n of names) {
    const p = join(root, n)
    try {
      if ((await stat(p)).mtimeMs < dayAgo) await rm(p, { recursive: true, force: true })
    } catch {
      /* in use; next time */
    }
  }
}

// ---------- paths inside archives ----------

/** Splits "D:\x.zip\folder\file" into the archive and the path inside it; null for normal paths. */
export async function splitArchivePath(p: string): Promise<{ archive: string; inner: string } | null> {
  let cur = resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      const s = await stat(cur)
      return s.isFile() && isArchiveName(cur) ? { archive: cur, inner: rest.reverse().join('\\') } : null
    } catch {
      /* not on disk: maybe inside an archive */
    }
    const up = dirname(cur)
    if (up === cur) return null
    rest.push(basename(cur))
    cur = up
  }
}

/** Path parts without empty, "." and ".." parts (7-Zip drops those too when extracting). */
const partsOf = (p: string): string[] => p.split(/[\\/]+/).filter((x) => x && x !== '.' && x !== '..')
/** The path 7-Zip knows an item by. */
const archiveName = (inner: string): string => partsOf(inner).join('/')
const innerKey = (inner: string): string => partsOf(inner).join('\\').toLowerCase()

/** "x.tar.gz" -> "x", "x.7z.001" -> "x", "x.zip" -> "x" */
function archiveStem(file: string): string {
  const name = basename(file)
  if (COMPOUND_TAR.test(name)) return name.replace(COMPOUND_TAR, '')
  return name.replace(/(\.[^.]+)?\.\d{3}$/, '').replace(/\.[^.]+$/, '') || name
}

/** ZIP, 7z, TAR and WIM can be changed; RAR, ISO, .tar.gz, split archives and the rest are read-only. */
function isEditable(archive: string): boolean {
  if (COMPOUND_TAR.test(archive) || /\.\d{3}$/.test(archive)) return false
  return EDITABLE_EXTS.includes(parse(archive).ext.slice(1).toLowerCase())
}

// ---------- listing ----------

interface RawItem {
  /** As 7-Zip lists it: what to give it back to delete or rename the item. */
  path: string
  isDir: boolean
  size: number
  modified: number
  encrypted: boolean
}

interface ArchiveIndex {
  stamp: string
  /** What 7-Zip reads: the archive, or the .tar decompressed from a .tar.gz. */
  source: string
  items: RawItem[]
  /** Folder inside the archive (lower case, "" for the top) -> its entries. */
  dirs: Map<string, FileEntry[]>
  /** Some files are encrypted. */
  encrypted: boolean
  /** The names are encrypted too (7z): even listing needed the password. */
  hiddenNames: boolean
}

const indexes = new Map<string, Promise<ArchiveIndex>>()

function parseTime(s: string | undefined): number {
  const m = s && /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(\.\d{1,3})?/.exec(s)
  if (!m) return 0
  const t = new Date(`${m[1]}T${m[2]}${m[3] ?? ''}`).getTime() // 7-Zip prints local time
  return Number.isNaN(t) ? 0 : t
}

function parseListing(text: string, fallbackName: string): RawItem[] {
  const start = text.indexOf('\n----------\n')
  if (start < 0) return []
  const items: RawItem[] = []
  for (const block of text.slice(start + 12).split(/\n\s*\n/)) {
    const f: Record<string, string> = {}
    for (const line of block.split('\n')) {
      const k = line.indexOf(' = ')
      if (k > 0) f[line.slice(0, k)] = line.slice(k + 3)
      else if (line.endsWith(' =')) f[line.slice(0, -2)] = ''
    }
    // .xz and .bz2 don't store the name of the file inside: there is no Path line at all.
    if (!('Path' in f) && !('Size' in f)) continue
    items.push({
      path: f.Path || fallbackName, // a .gz without a stored name
      isDir: f.Folder === '+' || /^D/.test(f.Attributes ?? ''),
      size: Number(f.Size) || 0,
      modified: parseTime(f.Modified),
      encrypted: f.Encrypted === '+'
    })
  }
  return items
}

async function listRaw(source: string, archive: string, sender?: WebContents): Promise<RawItem[]> {
  const r = await run(['l', '-slt', '-sccUTF-8', readPw(archive), { p: source }], { sender })
  // With a wrong password, 7-Zip sometimes crashes without saying why: check the 7z header itself.
  if (r.crashed && !r.stderr.trim() && (await hidesNames(source))) throw new PasswordError(archive)
  check(r, archive)
  return parseListing(r.stdout, parse(source).name)
}

/** Builds the folder tree. Many archives only list files, so their folders are made up from the paths. */
function buildDirs(archive: string, items: RawItem[]): Map<string, FileEntry[]> {
  const dirs = new Map<string, Map<string, FileEntry>>([['', new Map()]])
  const add = (parent: string[], name: string, isDir: boolean, size: number, modified: number): void => {
    const list = dirs.get(parent.join('\\').toLowerCase())!
    const key = name.toLowerCase() + (isDir ? '\\' : '')
    const known = list.get(key)
    if (known) {
      if (modified) known.modified = known.created = modified // an explicit folder entry after its files
      return
    }
    const parts = [...parent, name]
    const dot = name.lastIndexOf('.')
    list.set(key, {
      name,
      path: `${archive}\\${parts.join('\\')}`,
      isDir,
      size: isDir ? 0 : size,
      modified,
      created: modified,
      ext: isDir || dot <= 0 ? '' : name.slice(dot + 1).toLowerCase(),
      hidden: name.startsWith('.'),
      isLink: false
    })
    if (isDir) {
      const k = parts.join('\\').toLowerCase()
      if (!dirs.has(k)) dirs.set(k, new Map())
    }
  }
  for (const item of items) {
    // ".." and absolute paths are dropped, the same way 7-Zip extracts them.
    const parts = partsOf(item.path)
    if (!parts.length) continue
    for (let i = 0; i < parts.length - 1; i++) add(parts.slice(0, i), parts[i], true, 0, 0)
    add(parts.slice(0, -1), parts[parts.length - 1], item.isDir, item.size, item.modified)
  }
  return new Map([...dirs].map(([k, v]) => [k, [...v.values()]]))
}

async function makeIndex(archive: string, stamp: string, sender?: WebContents): Promise<ArchiveIndex> {
  let source = archive
  if (COMPOUND_TAR.test(archive)) {
    // .tar.gz: decompress the .tar once (kept for a day), then browse that.
    const outer = await listRaw(archive, archive, sender)
    if (outer.length === 1 && !outer[0].isDir && /\.tar$/i.test(outer[0].path)) {
      const dir = join(tempRoot(), `tar-${hash(archive.toLowerCase() + stamp)}`)
      const tar = join(dir, basename(outer[0].path))
      if (!existsSync(tar)) {
        await mkdir(dir, { recursive: true })
        try {
          await checkWrite(await run(['x', '-y', '-sccUTF-8', '-bso0', '-bsp1', readPw(archive), { p: archive }, { p: dir, prefix: '-o' }], { sender, label: 'Opening' }), dir, archive)
        } catch (err) {
          await rm(dir, { recursive: true, force: true }).catch(() => undefined)
          throw err
        }
      }
      source = tar
    }
  }
  const items = await listRaw(source, archive, sender)
  return {
    stamp,
    source,
    items,
    dirs: buildDirs(archive, items),
    encrypted: items.some((i) => i.encrypted),
    hiddenNames: await hidesNames(archive)
  }
}

const SEVEN_Z_SIGNATURE = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])
const AES_METHOD = Buffer.from([0x06, 0xf1, 0x07, 0x01])

/**
 * True if a 7z can't even be listed without its password ("hide file names"). Its header is then stored
 * encoded (0x17) with 7-Zip's AES method, which we can see without decrypting anything.
 */
async function hidesNames(file: string): Promise<boolean> {
  let fh
  try {
    fh = await open(file, 'r')
    const start = Buffer.alloc(32)
    await fh.read(start, 0, 32, 0)
    if (!start.subarray(0, 6).equals(SEVEN_Z_SIGNATURE)) return false
    const offset = Number(start.readBigUInt64LE(12))
    const size = Number(start.readBigUInt64LE(20))
    if (!size || size > 1024 * 1024) return false
    const header = Buffer.alloc(size)
    await fh.read(header, 0, size, 32 + offset)
    return header[0] === 0x17 && header.includes(AES_METHOD)
  } catch {
    return false
  } finally {
    await fh?.close()
  }
}

async function getIndex(archive: string, sender?: WebContents): Promise<ArchiveIndex> {
  const st = await stat(archive)
  const stamp = `${st.mtimeMs}|${st.size}`
  const key = archive.toLowerCase()
  const cached = indexes.get(key)
  if (cached) {
    const idx = await cached.catch(() => null)
    if (idx?.stamp === stamp) return idx
  }
  const p = makeIndex(archive, stamp, sender)
  indexes.delete(key)
  indexes.set(key, p)
  if (indexes.size > 20) indexes.delete(indexes.keys().next().value as string)
  p.catch(() => indexes.get(key) === p && indexes.delete(key)) // don't remember failures
  return p
}

const forget = (archive: string): boolean => indexes.delete(archive.toLowerCase())

/** Lists a folder inside an archive; null if the path isn't inside one. */
export async function listArchivePath(dir: string, sender?: WebContents): Promise<ListResult | null> {
  const split = await splitArchivePath(dir)
  if (!split) return null
  const base = { path: dir, archive: split.archive, editable: isEditable(split.archive) }
  try {
    const idx = await getIndex(split.archive, sender)
    const entries = idx.dirs.get(innerKey(split.inner))
    if (!entries) return { ...base, entries: [], error: "This folder isn't in the archive." }
    return { ...base, entries: [...entries] }
  } catch (err) {
    return { ...base, entries: [], error: message(err), needsPassword: err instanceof PasswordError }
  }
}

/** True for an archive's top or a folder inside it. */
export async function archiveFolderExists(p: string): Promise<boolean> {
  const split = await splitArchivePath(p)
  if (!split) return false
  if (!split.inner) return true
  try {
    return (await getIndex(split.archive)).dirs.has(innerKey(split.inner))
  } catch {
    return false
  }
}

// ---------- results ----------

const ok = (paths: string[] = []): OpResult => ({ ok: true, paths })
const fail = (err: unknown): OpResult =>
  err instanceof PasswordError ? { ok: false, error: err.message, needsPassword: err.archive } : { ok: false, error: message(err) }
const READ_ONLY = "Zyvera can't change this kind of archive (only ZIP, 7z, TAR and WIM). Extract the files first."

/** Items from one archive -> the archive, its index and the items' paths inside it. */
async function resolveItems(items: string[], sender?: WebContents): Promise<{ archive: string; idx: ArchiveIndex; inners: string[] }> {
  const splits = await Promise.all(items.map(splitArchivePath))
  const first = splits[0]
  if (!first || splits.some((s) => !s || !s.inner || s.archive.toLowerCase() !== first.archive.toLowerCase())) {
    throw new Error('Pick files from one archive at a time.')
  }
  const idx = await getIndex(first.archive, sender)
  return { archive: first.archive, idx, inners: splits.map((s) => partsOf(s!.inner).join('\\')) }
}

// ---------- extracting ----------

/**
 * Some ZIPs (Windows PowerShell's Compress-Archive, old .NET) separate folders with "\". Our 7-Zip is a Unix build, where
 * that's an ordinary letter: it would write "docs\notes.md" without making "docs" first, and wouldn't notice "..\".
 * Makes the folders in dest, and returns what to ask 7-Zip for: the names as stored (null: nothing special to do).
 * inners: the items wanted, or null for everything.
 */
async function backslashNames(idx: ArchiveIndex, dest: string, inners: string[] | null): Promise<string[] | null> {
  if (!idx.items.some((i) => i.path.includes('\\'))) return null
  const wanted = inners?.map(innerKey)
  const names: string[] = []
  for (const i of idx.items) {
    const key = innerKey(i.path)
    if (wanted && !wanted.some((w) => key === w || key.startsWith(w + '\\'))) continue
    if (i.path.includes('\\') && (/(^|[\\/])\.\.([\\/]|$)/.test(i.path) || /^([\\/]|[a-z]:)/i.test(i.path))) {
      throw new Error("This archive holds a file that would be written outside the folder you're extracting to, so it wasn't extracted.")
    }
    const parts = partsOf(i.path)
    await mkdir(join(dest, ...(i.isDir ? parts : parts.slice(0, -1))), { recursive: true })
    if (!i.isDir) names.push(i.path)
  }
  return names
}

/** Copies items out of an archive into a folder ("name (2)" if taken), like pasting them there. */
async function extractItems(sender: WebContents, items: string[], dest: string): Promise<OpResult> {
  if (await splitArchivePath(dest)) return fail("Can't extract into an archive. Pick a folder.")
  let staging = ''
  try {
    const { archive, idx, inners } = await resolveItems(items, sender)
    if (!(await stat(dest)).isDirectory()) throw new Error("The destination isn't a folder.")
    // 7-Zip recreates the folders inside the archive, so extract next to the destination and move the items up.
    staging = join(dest, `.facet-extract-${randomBytes(4).toString('hex')}`)
    await mkdir(staging)
    const names = (await backslashNames(idx, staging, inners)) ?? inners.map(archiveName)
    // No names would mean "everything" to 7-Zip: only empty folders were picked, and those are made already.
    if (names.length)
      await checkWrite(
        await run(['x', '-y', '-spd', '-sccUTF-8', '-bso0', '-bsp1', readPw(archive), { p: idx.source }, { p: staging, prefix: '-o' }, '--', ...names], {
          sender,
          label: 'Extracting'
        }),
        dest,
        archive
      )
    const mark = await markOf(archive)
    if (mark) await markTree(staging, mark)
    const done: string[] = []
    for (const inner of inners) {
      const target = uniqueTarget(dest, basename(inner))
      await rename(join(staging, inner), target)
      done.push(target)
    }
    return ok(done)
  } catch (err) {
    return fail(err)
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Extracts the whole archive into a new folder named after it, next to it (or in destDir). */
async function extractAll(sender: WebContents, archive: string, destDir?: string): Promise<OpResult> {
  const dir = destDir ?? dirname(archive)
  if (await splitArchivePath(dir)) return fail("Can't extract into an archive. Pick a folder.")
  const target = uniqueTarget(dir, archiveStem(archive) || 'Extracted')
  try {
    const idx = await getIndex(archive, sender)
    await mkdir(target)
    await backslashNames(idx, target, null)
    await checkWrite(await run(['x', '-y', '-sccUTF-8', '-bso0', '-bsp1', readPw(archive), { p: idx.source }, { p: target, prefix: '-o' }], { sender, label: 'Extracting' }), target, archive)
    const mark = await markOf(archive)
    if (mark) await markTree(target, mark)
    return ok([target])
  } catch (err) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    return fail(err)
  }
}

/** Extracts one file to a temporary folder so it can be opened or previewed; returns its path. */
async function openItem(sender: WebContents, item: string): Promise<OpResult> {
  try {
    const { archive, idx, inners } = await resolveItems([item], sender)
    const dir = join(tempRoot(), `open-${hash(archive.toLowerCase() + idx.stamp + inners[0].toLowerCase())}`)
    const out = join(dir, inners[0])
    if (existsSync(out)) return ok([out])
    await mkdir(dir, { recursive: true })
    try {
      const names = (await backslashNames(idx, dir, inners)) ?? [archiveName(inners[0])]
      if (names.length)
        await checkWrite(
          await run(['x', '-y', '-spd', '-sccUTF-8', '-bso0', '-bsp1', readPw(archive), { p: idx.source }, { p: dir, prefix: '-o' }, '--', ...names], { sender, label: 'Opening' }),
          dir,
          archive
        )
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw err
    }
    if (!existsSync(out)) throw new Error("This file couldn't be extracted.")
    const mark = await markOf(archive)
    if (mark) await markTree(out, mark)
    return ok([out])
  } catch (err) {
    return fail(err)
  }
}

/** Checks every file in the archive against its checksum. */
async function testArchive(sender: WebContents, archive: string): Promise<OpResult> {
  try {
    const idx = await getIndex(archive, sender)
    check(await run(['t', '-sccUTF-8', '-bso0', '-bsp1', readPw(archive), { p: idx.source }], { sender, label: 'Testing' }), archive)
    return ok()
  } catch (err) {
    return fail(err)
  }
}

/** Tries a password: the archive must list with it, and its smallest encrypted file must decrypt. */
async function unlock(sender: WebContents, archive: string, password: string): Promise<OpResult> {
  const key = pwKey(archive)
  const before = passwords.get(key)
  passwords.set(key, password)
  forget(archive)
  try {
    const idx = await getIndex(archive, sender)
    const smallest = idx.items.filter((i) => i.encrypted && !i.isDir).sort((a, b) => a.size - b.size)[0]
    if (smallest) check(await run(['t', '-sccUTF-8', '-bso0', readPw(archive), { p: idx.source }, '--', smallest.path]), archive)
    return ok()
  } catch (err) {
    if (before === undefined) passwords.delete(key)
    else passwords.set(key, before)
    forget(archive)
    return fail(err instanceof PasswordError ? new Error("That password isn't right.") : err)
  }
}

// ---------- changing archives ----------

/** An archive that can be changed, with the arguments every change needs. */
async function forEdit(archive: string, sender?: WebContents): Promise<{ idx: ArchiveIndex; pw: string[] }> {
  if (!isEditable(archive)) throw new Error(READ_ONLY)
  const idx = await getIndex(archive, sender)
  // 7-Zip can't ask for the password mid-way: get it first, so the changes are encrypted like the rest.
  if ((idx.encrypted || idx.hiddenNames) && !passwords.has(pwKey(archive))) throw new PasswordError(archive)
  const pw = writePw(archive)
  if (pw.length && archive.toLowerCase().endsWith('.zip')) pw.push('-mem=AES256')
  if (pw.length && idx.hiddenNames) pw.push('-mhe=on')
  return { idx, pw }
}

/** Raw items at or under a path inside the archive (folders often have no entry of their own). */
function itemsUnder(idx: ArchiveIndex, inner: string): { item: RawItem; rest: string[] }[] {
  const want = partsOf(inner).map((p) => p.toLowerCase())
  const out: { item: RawItem; rest: string[] }[] = []
  for (const item of idx.items) {
    const parts = partsOf(item.path)
    if (parts.length < want.length) continue
    if (want.every((w, i) => parts[i].toLowerCase() === w)) out.push({ item, rest: parts.slice(want.length) })
  }
  return out
}

async function finishEdit(r: Done, archive: string): Promise<void> {
  forget(archive)
  await checkWrite(r, dirname(archive), archive)
}

/**
 * Adds files and folders into a folder inside an archive. Names already there get " (2)", like pasting.
 * Items from another archive are extracted to a temporary folder first.
 */
async function addItems(sender: WebContents, sources: string[], destDir: string): Promise<OpResult> {
  const split = await splitArchivePath(destDir)
  if (!split) return fail('Not an archive.')
  let temp = ''
  try {
    const { idx, pw } = await forEdit(split.archive, sender)
    const destParts = partsOf(split.inner)
    const destKey = innerKey(split.inner)
    if (destParts.length && !idx.dirs.has(destKey)) throw new Error("This folder isn't in the archive.")

    // Files inside archives (this one or another): extract them first.
    const real: string[] = []
    const fromArchives = new Map<string, string[]>()
    for (const s of sources) {
      const sp = await splitArchivePath(s)
      if (!sp) real.push(s)
      else if (!sp.inner) real.push(sp.archive)
      else fromArchives.set(sp.archive, [...(fromArchives.get(sp.archive) ?? []), s])
    }
    if (fromArchives.size) {
      temp = join(tempRoot(), `add-${randomBytes(4).toString('hex')}`)
      await mkdir(temp, { recursive: true })
      for (const items of fromArchives.values()) {
        const r = await extractItems(sender, items, temp)
        if (!r.ok) return r
        real.push(...(r.paths ?? []))
      }
    }
    if (real.some((p) => resolve(p).toLowerCase() === resolve(split.archive).toLowerCase())) throw new Error("Can't put an archive inside itself.")

    const taken = new Set((idx.dirs.get(destKey) ?? []).map((e) => e.name.toLowerCase()))
    const links = real.map((from) => {
      const name = uniqueName(basename(resolve(from)), (n) => taken.has(n.toLowerCase()))
      taken.add(name.toLowerCase())
      return { from, to: [...destParts, name].join('/') }
    })
    const r = await run(['a', '-sccUTF-8', '-bso0', '-bsp1', ...pw, { p: split.archive }, '--', ...links.map((l) => l.to)], {
      sender,
      label: 'Adding',
      stage: { links, dirs: [] }
    })
    await finishEdit(r, split.archive)
    return ok(links.map((l) => `${split.archive}\\${l.to.split('/').join('\\')}`))
  } catch (err) {
    return fail(err)
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Deletes items (and everything in the folders among them) from one archive. */
async function removeItems(sender: WebContents, items: string[]): Promise<OpResult> {
  try {
    const { archive, inners } = await resolveItems(items, sender)
    const { idx, pw } = await forEdit(archive, sender)
    const names = new Set<string>()
    for (const inner of inners) for (const { item } of itemsUnder(idx, inner)) names.add(item.path)
    if (!names.size) return ok()
    await finishEdit(await run(['d', '-sccUTF-8', '-bso0', '-bsp1', ...pw, { p: archive }, '--', ...names], { sender, label: 'Deleting' }), archive)
    return ok()
  } catch (err) {
    return fail(err)
  }
}

/** Renames a file or folder inside an archive (a folder's contents move with it). */
async function renameItem(sender: WebContents, item: string, name: string): Promise<OpResult> {
  if (!validName(name)) return fail('That name isn\'t allowed. Names can\'t contain \\ / : * ? " < > |')
  try {
    const { archive, inners } = await resolveItems([item], sender)
    const { idx, pw } = await forEdit(archive, sender)
    const parts = partsOf(inners[0])
    const parentKey = parts.slice(0, -1).join('\\').toLowerCase()
    const old = parts[parts.length - 1]
    if (name === old) return ok([item])
    if (name.toLowerCase() !== old.toLowerCase() && (idx.dirs.get(parentKey) ?? []).some((e) => e.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`"${name}" already exists.`)
    }
    const prefix = [...parts.slice(0, -1), name]
    const pairs = itemsUnder(idx, inners[0]).flatMap(({ item: raw, rest }) => [raw.path, [...prefix, ...rest].join('/')])
    if (!pairs.length) throw new Error("This item isn't in the archive.")
    await finishEdit(await run(['rn', '-sccUTF-8', '-bso0', '-bsp1', ...pw, { p: archive }, '--', ...pairs], { sender, label: 'Renaming' }), archive)
    return ok([`${archive}\\${prefix.join('\\')}`])
  } catch (err) {
    return fail(err)
  }
}

/** Makes an empty folder inside an archive ("New folder (2)" if taken). */
async function mkdirInArchive(sender: WebContents, dir: string, name: string): Promise<OpResult> {
  if (!validName(name)) return fail("That name isn't allowed.")
  const split = await splitArchivePath(dir)
  if (!split) return fail('Not an archive.')
  try {
    const { idx, pw } = await forEdit(split.archive, sender)
    const destParts = partsOf(split.inner)
    const taken = new Set((idx.dirs.get(innerKey(split.inner)) ?? []).map((e) => e.name.toLowerCase()))
    const to = [...destParts, uniqueName(name, (n) => taken.has(n.toLowerCase()))].join('/')
    await finishEdit(await run(['a', '-sccUTF-8', '-bso0', ...pw, { p: split.archive }, '--', to], { sender, stage: { links: [], dirs: [to] } }), split.archive)
    return ok([`${split.archive}\\${to.split('/').join('\\')}`])
  } catch (err) {
    return fail(err)
  }
}

// ---------- creating ----------

const TYPE: Record<string, string> = { zip: 'zip', '7z': '7z', tar: 'tar', gz: 'gzip', xz: 'xz', bz2: 'bzip2' }

/** Removes a new archive and its volumes (x.zip.001, x.zip.002, ...) after a failure. */
async function removeOutput(out: string): Promise<void> {
  await rm(out, { force: true }).catch(() => undefined)
  const dir = dirname(out)
  const prefix = basename(out).toLowerCase() + '.'
  for (const n of await readdir(dir).catch(() => [] as string[])) {
    if (n.toLowerCase().startsWith(prefix) && /^\d{3}$/.test(n.slice(prefix.length))) await rm(join(dir, n), { force: true }).catch(() => undefined)
  }
}

/** Makes an archive of files and folders. The default name is the item's (one) or the folder's (several). */
async function create(sender: WebContents, paths: string[], opts: CreateOptions): Promise<OpResult> {
  if (!paths.length) return fail('Nothing to compress.')
  const fmt = FORMATS.find((f) => f.id === opts.format)
  if (!fmt) return fail('Unknown format.')
  const dir = opts.dir ?? dirname(resolve(paths[0]))
  if (await splitArchivePath(dir)) return fail("Can't save a new archive inside an archive. Pick a folder.")
  if (await Promise.all(paths.map(splitArchivePath)).then((s) => s.some(Boolean))) return fail('Extract these files first, then compress them.')

  let stem = opts.name?.trim()
  if (!stem) {
    stem = basename(dir) || 'Archive'
    if (paths.length === 1) {
      const one = resolve(paths[0])
      stem = (await stat(one).catch(() => null))?.isDirectory() ? basename(one) : parse(one).name
    }
  }
  const ext = `.${fmt.id}`
  if (stem.toLowerCase().endsWith(ext)) stem = stem.slice(0, -ext.length)
  if (fmt.single) {
    if (paths.length !== 1 || (await stat(paths[0])).isDirectory()) return fail(`${fmt.label} holds one file. Pick ZIP, 7z or TAR for several files or a folder.`)
    if (!opts.name?.trim()) stem = basename(paths[0]) // x.txt -> x.txt.gz
  }
  if (!validName(stem + ext)) return fail('That name isn\'t allowed. Names can\'t contain \\ / : * ? " < > |')

  const volumes = fmt.volumes && opts.volumeSize && opts.volumeSize > 0 ? Math.max(64 * 1024, Math.floor(opts.volumeSize)) : 0
  const outName = uniqueName(
    stem + ext,
    (n) => existsSync(join(dir, n)) || existsSync(join(dir, `${n}.001`)) || (fmt.id === 'rar' && existsSync(join(dir, n.replace(/\.rar$/i, '.part1.rar'))))
  )
  const out = join(dir, outName)

  if (fmt.id === 'rar') {
    const rar = await findRar(true)
    if (!rar) return fail('RAR needs WinRAR. Install it from win-rar.com, or pick 7z or ZIP.')
    try {
      const made = await createRar(sender, rar, out, paths.map((p) => resolve(p)), { ...opts, level: Math.max(0, Math.min(9, Math.round(opts.level ?? 5))) })
      if (opts.password) passwords.set(pwKey(made), opts.password)
      return ok([made])
    } catch (err) {
      return fail(err)
    }
  }
  // ZIP and 7z can store without compressing (level 0); gzip, xz and bzip2 always compress.
  const level = Math.max(fmt.id === 'zip' || fmt.id === '7z' ? 0 : 1, Math.min(9, Math.round(opts.level ?? 5)))
  const password = fmt.password && opts.password ? opts.password : ''

  // Items keep their names at the top of the archive, wherever they are on disk.
  const taken = new Set<string>()
  const links = paths.map((from) => {
    const name = uniqueName(basename(resolve(from)), (n) => taken.has(n.toLowerCase()))
    taken.add(name.toLowerCase())
    return { from, to: name }
  })
  const stage: Stage = { links, dirs: [] }
  const common = ['-sccUTF-8', '-bso0', '-bsp1']
  let temp = ''
  try {
    if (fmt.id.startsWith('tar.')) {
      // 7-Zip makes .tar.gz in two steps: the .tar, then the .gz of it.
      temp = join(tempRoot(), `make-${randomBytes(4).toString('hex')}`)
      await mkdir(temp, { recursive: true })
      const tarName = `${stem}.tar`
      await checkWrite(await run(['a', '-ttar', ...common, { p: join(temp, tarName) }, '--', ...links.map((l) => l.to)], { sender, label: 'Compressing', stage }), temp)
      const kind = TYPE[fmt.id.slice(4)]
      await checkWrite(await run(['a', `-t${kind}`, `-mx${level}`, ...common, { p: out }, '--', tarName], { sender, label: 'Compressing', cwd: temp }), dir)
    } else {
      const args = ['a', `-t${TYPE[fmt.id]}`, ...common]
      if (fmt.levels) args.push(`-mx${level}`)
      if (fmt.id === 'zip') args.push('-mcu=on')
      if (password) {
        args.push(`-p${password}`)
        if (fmt.id === 'zip') args.push('-mem=AES256')
        if (fmt.id === '7z' && opts.encryptNames) args.push('-mhe=on')
      }
      if (volumes) args.push(`-v${volumes}b`)
      await checkWrite(await run([...args, { p: out }, '--', ...links.map((l) => l.to)], { sender, label: 'Compressing', stage }), dir)
    }
    const made = volumes && existsSync(`${out}.001`) ? `${out}.001` : out
    if (password) passwords.set(pwKey(made), password) // open it right away without asking
    return ok([made])
  } catch (err) {
    await removeOutput(out)
    return fail(err)
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

// ---------- IPC ----------

const isPath = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096
const pathList = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isPath).slice(0, 10_000) : [])
const INVALID = fail('Invalid path')

function createOptions(v: unknown): CreateOptions | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (!FORMATS.some((f) => f.id === o.format)) return null
  return {
    name: typeof o.name === 'string' ? o.name.slice(0, 250) : '',
    dir: isPath(o.dir) ? o.dir : undefined,
    format: o.format as CreateOptions['format'],
    level: typeof o.level === 'number' ? o.level : 5,
    password: typeof o.password === 'string' ? o.password.slice(0, 500) : undefined,
    encryptNames: o.encryptNames === true,
    volumeSize: typeof o.volumeSize === 'number' && Number.isFinite(o.volumeSize) ? o.volumeSize : undefined,
    rar:
      o.rar && typeof o.rar === 'object'
        ? (({ recovery, solid, lock, rar4 }: Record<string, unknown>) => ({ recovery: recovery === true, solid: solid === true, lock: lock === true, rar4: rar4 === true }))(
            o.rar as Record<string, unknown>
          )
        : undefined
  }
}

export function setupArchives(): void {
  setTimeout(() => void cleanTemp(), 5000)
  ipcMain.handle(ARCHIVE_IPC.extract, (e, items: unknown, dest: unknown) => (isPath(dest) ? extractItems(e.sender, pathList(items), dest) : fail('Invalid destination')))
  ipcMain.handle(ARCHIVE_IPC.extractAll, (e, archive: unknown, dest: unknown) => (isPath(archive) ? extractAll(e.sender, archive, isPath(dest) ? dest : undefined) : INVALID))
  ipcMain.handle(ARCHIVE_IPC.open, (e, item: unknown) => (isPath(item) ? openItem(e.sender, item) : INVALID))
  ipcMain.handle(ARCHIVE_IPC.create, (e, list: unknown, opts: unknown) => {
    const o = createOptions(opts)
    return o ? create(e.sender, pathList(list), o) : fail('Invalid options')
  })
  ipcMain.handle(ARCHIVE_IPC.add, (e, list: unknown, dest: unknown) => (isPath(dest) ? addItems(e.sender, pathList(list), dest) : INVALID))
  ipcMain.handle(ARCHIVE_IPC.remove, (e, list: unknown) => removeItems(e.sender, pathList(list)))
  ipcMain.handle(ARCHIVE_IPC.rename, (e, item: unknown, name: unknown) => (isPath(item) && typeof name === 'string' ? renameItem(e.sender, item, name.trim()) : INVALID))
  ipcMain.handle(ARCHIVE_IPC.mkdir, (e, dir: unknown, name: unknown) => (isPath(dir) && typeof name === 'string' ? mkdirInArchive(e.sender, dir, name) : INVALID))
  ipcMain.handle(ARCHIVE_IPC.test, (e, archive: unknown) => (isPath(archive) ? testArchive(e.sender, archive) : INVALID))
  ipcMain.handle(ARCHIVE_IPC.unlock, (e, archive: unknown, password: unknown) =>
    isPath(archive) && typeof password === 'string' && password ? unlock(e.sender, archive, password) : fail('Type the password.')
  )
  ipcMain.on(ARCHIVE_IPC.cancel, () => cancelAll())
  ipcMain.handle(ARCHIVE_IPC.tools, async () => ({ winrar: !!(await findRar(true)) }))
  app.on('will-quit', () => child?.kill())
}
