import { app, ipcMain, shell, type WebContents } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { access, chmod, cp, lstat, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { OpResult } from '@shared/fs'
import { VEXA_IPC, type GitStatus, type CompareResult, type CompareRow, type Clash, type ClashChoice, type DuplicateGroup, type DuplicateResult, type HashAlgorithm, type RecycledItem, type UsageNode, type UsageProgress } from '@shared/vexa'
import { mappedDrivesFast } from './network'
import { defaultFoldersState, setDefaultFolders } from './defaultFolders'
import { iconChanged, iconsInFile, setShortcutIcon, shellIcon, shortcutInfo } from './shellIcons'
import { uniqueTarget } from './paths'
import { copyOrMove } from './transfer'

/**
 * Vexa's tools: clashes before a copy, undo of moves and deletes, the Recycle Bin, disk usage, duplicates, folder
 * sizes, checksums and the icons of apps and custom folders.
 */

const run = promisify(execFile)
const isPath = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096
const paths = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isPath).slice(0, 10_000) : [])
const fail = (err: unknown): OpResult => ({ ok: false, error: err instanceof Error ? err.message.replace(/^\w+: /, '') : String(err) })
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const BS = '\\'

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))])
}

/** At most n file system calls at once (a scan of C: would otherwise open thousands). */
function limiter(n: number): <T>(f: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: (() => void)[] = []
  return async (f) => {
    if (active >= n) await new Promise<void>((r) => waiting.push(r))
    active++
    try {
      return await f()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
}

// ---------- clashes and undo ----------

/** The items that would land on a name already taken in destDir. */
async function clashes(sources: string[], destDir: string, move: boolean): Promise<Clash[]> {
  const out: Clash[] = []
  const seen = new Set<string>()
  for (const src of sources) {
    const name = basename(src)
    const there = join(destDir, name)
    if (same(src, there) && move) continue // already there
    if (seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    if (same(src, there)) continue // a copy into its own folder: always "name (2)"
    try {
      const [a, b] = await Promise.all([lstat(src), lstat(there)])
      out.push({
        src,
        dest: there,
        name,
        isDir: a.isDirectory(),
        srcSize: a.isDirectory() ? 0 : a.size,
        srcModified: a.mtimeMs,
        destSize: b.isDirectory() ? 0 : b.size,
        destModified: b.mtimeMs,
        mismatch: a.isDirectory() !== b.isDirectory()
      })
    } catch {
      // not there (or the source is gone: the job reports that)
    }
  }
  return out
}

/** Undo of a move or rename: each item goes back to where it was (if that name is free). */
async function moveBack(pairs: [string, string][]): Promise<OpResult> {
  const back: string[] = []
  const errors: string[] = []
  for (const [was, now] of pairs) {
    if (!existsSync(now)) continue
    if (existsSync(was) && !same(was, now)) {
      errors.push(basename(was))
      continue
    }
    try {
      await mkdir(dirname(was), { recursive: true })
      try {
        await rename(now, was)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
        await cp(now, was, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
        await rm(now, { recursive: true, force: true })
      }
      back.push(was)
    } catch {
      errors.push(basename(was))
    }
  }
  if (!back.length && errors.length) return { ok: false, error: `Couldn't put back ${errors.slice(0, 3).join(', ')}: the name is taken or the item is in use.` }
  return { ok: true, paths: back, note: errors.length ? `${errors.length} item${errors.length === 1 ? '' : 's'} couldn't go back: ${errors.slice(0, 3).join(', ')}` : undefined }
}

// ---------- Recycle Bin ----------
// Each drive keeps deleted items in X:\$Recycle.Bin\<your SID>: "$Rxxxxxx" is the item, "$Ixxxxxx" says where it
// came from, its size and when. Restoring renames $R back to its place and removes $I, as Explorer does.

let sidCache: string | null | undefined
async function userSid(): Promise<string | null> {
  if (sidCache !== undefined) return sidCache
  try {
    // Windows' own whoami (a "whoami" from Git or Cygwin earlier on PATH knows no /user).
    const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe')
    const { stdout } = await run(exe, ['/user', '/fo', 'csv', '/nh'], { windowsHide: true })
    sidCache = /"(S-1-[\d-]+)"/.exec(stdout)?.[1] ?? null
  } catch {
    sidCache = null
  }
  return sidCache
}

async function binDirs(): Promise<string[]> {
  const sid = await userSid()
  if (!sid) return []
  const remote = new Set((await mappedDrivesFast(300)).map((d) => d.letter.toUpperCase()))
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter((l) => !remote.has(`${l}:`))
  const found = await Promise.all(
    letters.map(async (l) => {
      const dir = [`${l}:`, '$Recycle.Bin', sid].join(BS)
      return (await withTimeout(access(dir).then(() => true, () => false), 800, false)) ? dir : null
    })
  )
  return found.filter((d): d is string => !!d)
}

function parseRecord(buf: Buffer): { size: number; deleted: number; original: string } | null {
  if (buf.length < 24) return null
  const version = Number(buf.readBigInt64LE(0))
  const size = Number(buf.readBigInt64LE(8))
  const deleted = Number(buf.readBigInt64LE(16) / 10000n) - 11644473600000
  let original: string
  if (version === 2 && buf.length >= 28) {
    const len = buf.readInt32LE(24)
    original = buf.toString('utf16le', 28, Math.min(buf.length, 28 + Math.max(0, len) * 2))
  } else if (version === 1) original = buf.toString('utf16le', 24, Math.min(buf.length, 24 + 520))
  else return null
  original = original.split('\0')[0]
  return original ? { size, deleted, original } : null
}

const itemOf = (record: string): string => join(dirname(record), '$R' + basename(record).slice(2))

async function recycleList(): Promise<RecycledItem[]> {
  const out: RecycledItem[] = []
  for (const dir of await binDirs()) {
    let names: string[] = []
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    await Promise.all(
      names
        .filter((n) => n.startsWith('$I'))
        .map(async (n) => {
          const id = join(dir, n)
          try {
            const rec = parseRecord(await readFile(id))
            if (!rec) return
            const s = await lstat(itemOf(id))
            out.push({ id, name: basename(rec.original), original: rec.original, deleted: rec.deleted, size: rec.size, isDir: s.isDirectory() })
          } catch {
            // the item itself is gone: nothing to show
          }
        })
    )
  }
  return out.sort((a, b) => b.deleted - a.deleted)
}

/** Only records in your own Recycle Bin folders. */
async function validIds(ids: string[]): Promise<string[]> {
  const dirs = await binDirs()
  return ids.filter((id) => basename(id).startsWith('$I') && dirs.some((d) => same(dirname(id), d)))
}

async function recycleRestore(ids: string[]): Promise<OpResult> {
  const restored: string[] = []
  const errors: string[] = []
  for (const id of await validIds(ids)) {
    try {
      const rec = parseRecord(await readFile(id))
      if (!rec) continue
      await mkdir(dirname(rec.original), { recursive: true })
      // Something new took the name since: restore beside it, as "name (2)".
      const target = existsSync(rec.original) ? uniqueTarget(dirname(rec.original), basename(rec.original)) : rec.original
      await rename(itemOf(id), target)
      await rm(id, { force: true })
      restored.push(target)
    } catch {
      errors.push(basename(id))
    }
  }
  if (!restored.length && errors.length) return { ok: false, error: "Couldn't restore: the items are in use or their folder can't be written." }
  return { ok: true, paths: restored, note: errors.length ? `${errors.length} couldn't be restored.` : undefined }
}

async function recycleRemove(ids: string[]): Promise<OpResult> {
  let n = 0
  for (const id of await validIds(ids)) {
    try {
      await rm(itemOf(id), { recursive: true, force: true })
      await rm(id, { force: true })
      n++
    } catch {
      // in use: stays
    }
  }
  return n || !ids.length ? { ok: true } : { ok: false, error: "Couldn't delete: the items are in use." }
}

/** Undo of a delete: the newest Recycle Bin item of each original path comes back. */
async function untrash(originals: string[]): Promise<OpResult> {
  const all = await recycleList()
  const ids = originals.map((p) => all.find((x) => same(x.original, p))?.id).filter((id): id is string => !!id)
  if (!ids.length) return { ok: false, error: "They aren't in the Recycle Bin any more." }
  return recycleRestore(ids)
}

// ---------- sizes, disk usage, duplicates ----------

/** Folder sizes found by any scan, for the Size column (10 minutes). */
const sizeCache = new Map<string, { size: number; at: number }>()
const SIZE_TTL = 10 * 60_000
/** Children kept in the usage tree, levels below the folder scanned. */
const KEEP_DEPTH = 4
const KEEP_CHILDREN = 60

interface Scan {
  cancelled: boolean
  files: number
  bytes: number
  current: string
  sent: number
  sender?: WebContents
  deadline?: number
}
const scans = new Map<number, Scan>()
const fsCall = limiter(48)

function report(w: Scan): void {
  if (!w.sender || Date.now() - w.sent < 150) return
  w.sent = Date.now()
  const p: UsageProgress = { files: w.files, bytes: w.bytes, current: w.current }
  if (!w.sender.isDestroyed()) w.sender.send(VEXA_IPC.scanProgress, p)
}

const stopped = (w: Scan): boolean => w.cancelled || (w.deadline !== undefined && Date.now() > w.deadline)

/** Sizes everything under dir; keeps the biggest items for the first levels (the treemap). */
async function scanDir(dir: string, depth: number, w: Scan): Promise<UsageNode> {
  const node: UsageNode = { name: basename(dir) || dir, path: dir, size: 0, isDir: true, files: 0 }
  if (stopped(w)) return node
  let list: import('node:fs').Dirent[] = []
  try {
    list = await fsCall(() => readdir(dir, { withFileTypes: true }))
  } catch {
    return node
  }
  w.current = dir
  const kids: UsageNode[] = []
  const keep = depth < KEEP_DEPTH
  await Promise.all(
    list.map(async (d) => {
      if (stopped(w) || d.isSymbolicLink()) return // junctions ("Application Data") would count things twice
      const p = join(dir, d.name)
      if (d.isDirectory()) {
        const k = await scanDir(p, depth + 1, w)
        node.size += k.size
        node.files += k.files
        if (keep) kids.push(k)
      } else {
        let size = 0
        try {
          size = (await fsCall(() => lstat(p))).size
        } catch {
          // gone or locked
        }
        node.size += size
        node.files++
        w.files++
        w.bytes += size
        if (keep) kids.push({ name: d.name, path: p, size, isDir: false, files: 1 })
      }
    })
  )
  if (!stopped(w)) sizeCache.set(dir.toLowerCase(), { size: node.size, at: Date.now() })
  if (keep) {
    kids.sort((a, b) => b.size - a.size)
    node.children = kids.slice(0, KEEP_CHILDREN)
    node.rest = kids.slice(KEEP_CHILDREN).reduce((n, k) => n + k.size, 0)
  }
  report(w)
  return node
}

async function usage(sender: WebContents, root: string): Promise<UsageNode | { error: string }> {
  try {
    if (!(await stat(root)).isDirectory()) return { error: 'Not a folder.' }
  } catch {
    return { error: "Can't open this folder." }
  }
  const w: Scan = { cancelled: false, files: 0, bytes: 0, current: root, sent: 0, sender }
  if (scans.get(sender.id)) scans.get(sender.id)!.cancelled = true
  scans.set(sender.id, w)
  const node = await scanDir(root, 0, w)
  if (scans.get(sender.id) === w) scans.delete(sender.id)
  return w.cancelled ? { error: 'Stopped.' } : node
}

/** Folder sizes for the Size column: from a recent scan, else counted now (given up after a few seconds). */
async function folderSizes(list: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {}
  for (const p of list) {
    const hit = sizeCache.get(p.toLowerCase())
    if (hit && Date.now() - hit.at < SIZE_TTL) {
      out[p] = hit.size
      continue
    }
    const w: Scan = { cancelled: false, files: 0, bytes: 0, current: p, sent: 0, deadline: Date.now() + 4000 }
    const node = await scanDir(p, KEEP_DEPTH, w)
    out[p] = stopped(w) ? null : node.size
  }
  return out
}

/** Same first and last 16 KB: likely the same file (checked in full next). */
async function quickHash(p: string, size: number): Promise<string> {
  const h = await open(p, 'r')
  try {
    const n = Math.min(size, 16384)
    const buf = Buffer.alloc(n * 2)
    await h.read(buf, 0, n, 0)
    if (size > n) await h.read(buf, n, n, Math.max(n, size - n))
    return createHash('sha1').update(buf).digest('hex')
  } finally {
    await h.close()
  }
}

function fullHash(p: string, algo: HashAlgorithm = 'sha1', w?: Scan): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash(algo)
    const s = createReadStream(p, { highWaterMark: 1024 * 1024 })
    s.on('data', (c) => {
      if (w?.cancelled) s.destroy(new Error('Stopped.'))
      else h.update(c)
    })
    s.on('error', reject)
    s.on('end', () => resolve(h.digest('hex')))
  })
}

const MAX_FILES = 500_000

async function duplicates(sender: WebContents, root: string): Promise<DuplicateResult | { error: string }> {
  const w: Scan = { cancelled: false, files: 0, bytes: 0, current: root, sent: 0, sender }
  if (scans.get(sender.id)) scans.get(sender.id)!.cancelled = true
  scans.set(sender.id, w)
  const bySize = new Map<number, string[]>()
  let capped = false
  const walk = async (dir: string): Promise<void> => {
    if (w.cancelled || capped) return
    let list: import('node:fs').Dirent[] = []
    try {
      list = await fsCall(() => readdir(dir, { withFileTypes: true }))
    } catch {
      return
    }
    w.current = dir
    await Promise.all(
      list.map(async (d) => {
        if (w.cancelled || d.isSymbolicLink()) return
        const p = join(dir, d.name)
        if (d.isDirectory()) return walk(p)
        if (w.files >= MAX_FILES) {
          capped = true
          return
        }
        try {
          const size = (await fsCall(() => lstat(p))).size
          w.files++
          w.bytes += size
          if (size > 0) bySize.set(size, [...(bySize.get(size) ?? []), p])
        } catch {
          // gone or locked
        }
      })
    )
    report(w)
  }
  await walk(root)
  const groups: DuplicateGroup[] = []
  // Only files that share a size can be the same; then the same ends; then the same contents.
  const candidates = [...bySize].filter(([, l]) => l.length > 1).sort((a, b) => b[0] - a[0])
  for (const [size, list] of candidates) {
    if (w.cancelled) break
    const byQuick = new Map<string, string[]>()
    for (const p of list) {
      w.current = p
      report(w)
      try {
        const q = await quickHash(p, size)
        byQuick.set(q, [...(byQuick.get(q) ?? []), p])
      } catch {
        // locked
      }
    }
    for (const same16 of byQuick.values()) {
      if (same16.length < 2) continue
      if (size <= 32768) {
        groups.push({ size, paths: same16 })
        continue
      }
      const byFull = new Map<string, string[]>()
      for (const p of same16) {
        if (w.cancelled) break
        w.current = p
        report(w)
        try {
          const h = await fullHash(p, 'sha1', w)
          byFull.set(h, [...(byFull.get(h) ?? []), p])
        } catch {
          // locked or stopped
        }
      }
      for (const g of byFull.values()) if (g.length > 1) groups.push({ size, paths: g })
    }
  }
  if (scans.get(sender.id) === w) scans.delete(sender.id)
  if (w.cancelled) return { error: 'Stopped.' }
  groups.sort((a, b) => b.size * (b.paths.length - 1) - a.size * (a.paths.length - 1))
  return { groups, files: w.files, capped }
}

// ---------- icons ----------

const ICON_EXT = new Set(['exe', 'lnk', 'ico', 'msi', 'url', 'appref-ms', 'cpl', 'scr', 'com'])
const iconCache = new Map<string, string | null>()

/** A folder shows Windows' icon only when desktop.ini gives it one of its own (Documents, Pictures, apps' folders). */
async function folderHasIcon(p: string): Promise<boolean> {
  try {
    const buf = await readFile(join(p, 'desktop.ini'))
    // Saved as UTF-16 (with a byte order mark) or as plain ANSI.
    const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('latin1')
    return /^\s*(IconResource|IconFile)\s*=/im.test(text)
  } catch {
    return false
  }
}

// ---------- comparing two folders ----------

async function compareFolders(left: string, right: string): Promise<CompareResult> {
  const rows: CompareRow[] = []
  const LIMIT = 100_000
  let more = false
  const side = async (dir: string): Promise<Map<string, { isDir: boolean; size: number; modified: number; name: string }>> => {
    const out = new Map<string, { isDir: boolean; size: number; modified: number; name: string }>()
    for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (d.isSymbolicLink()) continue
      const st = await stat(join(dir, d.name)).catch(() => null)
      if (!st) continue
      out.set(d.name.toLowerCase(), { isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modified: st.mtimeMs, name: d.name })
    }
    return out
  }
  const walk = async (rel: string): Promise<void> => {
    if (rows.length > LIMIT) {
      more = true
      return
    }
    const [a, b] = await Promise.all([side(rel ? join(left, rel) : left), side(rel ? join(right, rel) : right)])
    const keys = [...new Set([...a.keys(), ...b.keys()])].sort()
    for (const k of keys) {
      const x = a.get(k)
      const y = b.get(k)
      const name = (x ?? y)!.name
      const r = rel ? `${rel}${BS}${name}` : name
      if (x && y && x.isDir && y.isDir) {
        await walk(r)
        continue
      }
      const status: CompareRow['status'] = !y
        ? 'only-left'
        : !x
          ? 'only-right'
          : x.isDir !== y.isDir
            ? 'differ'
            : x.size === y.size && Math.abs(x.modified - y.modified) < 2000
              ? 'same'
              : Math.abs(x.modified - y.modified) < 2000
                ? 'differ'
                : x.modified > y.modified
                  ? 'newer-left'
                  : 'newer-right'
      rows.push({ rel: r, isDir: (x ?? y)!.isDir, left: x && { size: x.size, modified: x.modified }, right: y && { size: y.size, modified: y.modified }, status })
    }
  }
  await walk('')
  return { rows, more }
}

// ---------- git (through the git the user has installed) and a terminal ----------

const gitCache = new Map<string, { at: number; status: GitStatus | null }>()

async function gitStatus(dir: string): Promise<GitStatus | null> {
  const hit = gitCache.get(dir.toLowerCase())
  if (hit && Date.now() - hit.at < 3000) return hit.status
  let status: GitStatus | null = null
  try {
    // Paths are worked out from the folder as Vexa names it (git may spell it differently: long names, slashes),
    // using where it sits inside the repository.
    const inside = (await run('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree', '--show-prefix'], { windowsHide: true, timeout: 5000 })).stdout.split(/\r?\n/)
    if (inside[0] === 'true') {
      const prefix = (inside[1] ?? '').trim()
      const top = dir.replace(/[\\/]+$/, '')
      const out = (await run('git', ['-C', dir, 'status', '--porcelain=v1', '-z', '-b', '--untracked-files=normal', '--', '.'], { windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 * 1024 })).stdout
      const parts = out.split('\0')
      status = { branch: '', files: {}, dirs: {} }
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]
        if (!p) continue
        if (p.startsWith('## ')) {
          status.branch = p.slice(3).split('...')[0].replace(/^No commits yet on /, '')
          continue
        }
        const x = p[0]
        const y = p[1]
        if (x === 'R' || x === 'C') i++ // the old name follows
        // Relative to the repository's top; only what's inside this folder counts.
        if (!p.slice(3).startsWith(prefix)) continue
        const rel = p.slice(3 + prefix.length)
        if (!rel) continue
        const code = x === '?' ? '?' : x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D') ? 'U' : y !== ' ' ? y : x
        const full = (top + BS + rel.replace(/\//g, BS)).replace(/[\\/]+$/, '')
        status.files[full.toLowerCase()] = code
        // Every folder above it holds a change.
        let d = full
        while (d.length > top.length) {
          d = d.slice(0, d.lastIndexOf(BS))
          if (d.length < top.length) break
          status.dirs[d.toLowerCase()] = 'M'
        }
      }
    }
  } catch {
    status = null // not a repository, or no git
  }
  gitCache.set(dir.toLowerCase(), { at: Date.now(), status })
  if (gitCache.size > 200) gitCache.clear()
  return status
}

/** A terminal window in a folder: Windows Terminal when it's installed, else PowerShell. */
async function openTerminal(dir: string): Promise<OpResult> {
  try {
    if (!(await stat(dir)).isDirectory()) return { ok: false, error: 'Not a folder.' }
    const hasWt = await run('where.exe', ['wt.exe'], { windowsHide: true }).then(
      () => true,
      () => false
    )
    const child = hasWt
      ? spawn('wt.exe', ['-d', dir], { detached: true, stdio: 'ignore' })
      : spawn('cmd.exe', ['/c', 'start', '""', 'powershell.exe', '-NoExit'], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

// ---------- recent files (Windows' own list, as Explorer's Quick access shows it) ----------

async function recentFiles(max: number): Promise<{ path: string; name: string; when: number }[]> {
  // Windows' own folder (not Electron's appData, which a dev profile moves).
  const dir = join(process.env.APPDATA || join(app.getPath('home'), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Recent')
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => /\.lnk$/i.test(n))
  const links = await Promise.all(
    names.map(async (n) => {
      try {
        return { lnk: join(dir, n), when: (await stat(join(dir, n))).mtimeMs }
      } catch {
        return null
      }
    })
  )
  const out: { path: string; name: string; when: number }[] = []
  const seen = new Set<string>()
  for (const l of links.filter((x): x is { lnk: string; when: number } => !!x).sort((a, b) => b.when - a.when)) {
    if (out.length >= max) break
    try {
      const target = shell.readShortcutLink(l.lnk).target
      if (!target || seen.has(target.toLowerCase())) continue
      seen.add(target.toLowerCase())
      const st = await stat(target).catch(() => null)
      if (!st || st.isDirectory()) continue
      out.push({ path: target, name: basename(target), when: l.when })
    } catch {
      /* not a readable shortcut */
    }
  }
  return out
}

// ---------- changing an icon (folders through desktop.ini, shortcuts through the .lnk) ----------

const SHELL_SECTION = '[.ShellClassInfo]'

async function readIni(ini: string): Promise<{ text: string; utf16: boolean } | null> {
  try {
    const buf = await readFile(ini)
    const utf16 = buf[0] === 0xff && buf[1] === 0xfe
    return { text: utf16 ? buf.toString('utf16le').replace(/^\uFEFF/, '') : buf.toString('latin1'), utf16 }
  } catch {
    return null
  }
}

/** What icon an item has now ("C:\\x.dll,3"), and whether Vexa can change it. */
async function iconInfo(p: string): Promise<{ kind: 'folder' | 'shortcut' | null; current: string }> {
  try {
    const st = await stat(p)
    if (st.isDirectory()) {
      const ini = await readIni(join(p, 'desktop.ini'))
      const m = ini && /^\s*IconResource\s*=\s*(.+?)\s*$/im.exec(ini.text)
      const f = ini && /^\s*IconFile\s*=\s*(.+?)\s*$/im.exec(ini.text)
      const i = ini && /^\s*IconIndex\s*=\s*(-?\d+)\s*$/im.exec(ini.text)
      return { kind: 'folder', current: m ? m[1] : f ? `${f[1]},${i ? i[1] : 0}` : '' }
    }
    if (/\.lnk$/i.test(p)) {
      const info = await shortcutInfo(p)
      return { kind: info ? 'shortcut' : null, current: info?.icon ?? '' }
    }
  } catch {
    /* gone */
  }
  return { kind: null, current: '' }
}

/** Sets (or with null, removes) a folder's or shortcut's own icon. */
async function setIcon(p: string, location: string | null): Promise<OpResult> {
  const { kind } = await iconInfo(p)
  if (!kind) return { ok: false, error: 'Only folders and shortcuts can have their icon changed.' }
  if (kind === 'shortcut') {
    // A read-only shortcut (copied from a system folder) is unlocked for the change, then locked again.
    const mode = (await stat(p)).mode
    const locked = (mode & 0o200) === 0
    if (locked) await chmod(p, 0o666)
    const err = await setShortcutIcon(p, location ?? ',0').finally(() => (locked ? chmod(p, mode).catch(() => undefined) : undefined))
    iconCache.delete(p.toLowerCase())
    return err ? { ok: false, error: err } : { ok: true }
  }
  const ini = join(p, 'desktop.ini')
  const old = await readIni(ini)
  const lines = old ? old.text.split(/\r?\n/) : []
  // Take out the icon lines of [.ShellClassInfo], then put the new one in.
  let start = lines.findIndex((l) => l.trim().toLowerCase() === SHELL_SECTION.toLowerCase())
  const inSection = (i: number): boolean => {
    if (start < 0 || i <= start) return false
    for (let n = start + 1; n <= i; n++) if (/^\s*\[/.test(lines[n])) return false
    return true
  }
  const kept = lines.filter((l, i) => !(inSection(i) && /^\s*(IconResource|IconFile|IconIndex)\s*=/i.test(l)))
  start = kept.findIndex((l) => l.trim().toLowerCase() === SHELL_SECTION.toLowerCase())
  if (location) {
    if (start < 0) kept.unshift(SHELL_SECTION, `IconResource=${location}`)
    else kept.splice(start + 1, 0, `IconResource=${location}`)
  }
  // Nothing left but an empty section: no desktop.ini at all.
  const meaningful = kept.filter((l) => l.trim() && l.trim().toLowerCase() !== SHELL_SECTION.toLowerCase())
  try {
    await run('attrib.exe', ['-s', '-h', '-r', ini]).catch(() => undefined)
    if (!meaningful.length) await rm(ini, { force: true })
    else {
      const text = kept.join('\r\n').replace(/(\r\n)*$/, '\r\n')
      // UTF-16 keeps paths with any letters; Windows reads both.
      await writeFile(ini, old && !old.utf16 && /^[\x00-\x7f]*$/.test(text) ? Buffer.from(text, 'latin1') : Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))
      await run('attrib.exe', ['+s', '+h', ini])
    }
    // Explorer only reads desktop.ini of folders marked read-only (or system).
    if (location) await run('attrib.exe', ['+r', p]).catch(() => undefined)
    iconCache.delete(p.toLowerCase())
    iconChanged(p)
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

async function iconOf(p: string, isDir: boolean): Promise<string | null> {
  const key = p.toLowerCase()
  if (iconCache.has(key)) return iconCache.get(key)!
  let url: string | null = null
  try {
    const ext = p.split('.').pop()?.toLowerCase() ?? ''
    if (isDir ? await folderHasIcon(p) : ICON_EXT.has(ext)) {
      // The shell's icon (what Explorer shows); Electron's own lookup gives the generic one for apps.
      url = await shellIcon(p)
      if (!url) {
        const img = await app.getFileIcon(p, { size: 'large' })
        url = img.isEmpty() ? null : img.toDataURL()
      }
    }
  } catch {
    url = null
  }
  if (iconCache.size > 2000) iconCache.clear()
  iconCache.set(key, url)
  return url
}

// ---------- setup ----------

export function setupVexaTools(): void {
  ipcMain.handle(VEXA_IPC.clashes, (_e, list: unknown, dest: unknown, move: unknown) => (isPath(dest) ? clashes(paths(list), dest, move === true) : []))
  ipcMain.handle(VEXA_IPC.transfer, (e, list: unknown, dest: unknown, move: unknown, choices: unknown) => {
    if (!isPath(dest)) return fail('Invalid destination')
    const picked: Record<string, ClashChoice> = {}
    if (choices && typeof choices === 'object')
      for (const [k, v] of Object.entries(choices as Record<string, unknown>)) if (v === 'replace' || v === 'skip' || v === 'keep') picked[k] = v
    return copyOrMove(e.sender, paths(list), dest, move === true, picked)
  })
  ipcMain.handle(VEXA_IPC.moveBack, (_e, list: unknown) =>
    moveBack(Array.isArray(list) ? (list.filter((p) => Array.isArray(p) && isPath(p[0]) && isPath(p[1])) as [string, string][]).slice(0, 10_000) : [])
  )
  ipcMain.handle(VEXA_IPC.recycleList, () => recycleList())
  ipcMain.handle(VEXA_IPC.recycleRestore, (_e, ids: unknown) => recycleRestore(paths(ids)))
  ipcMain.handle(VEXA_IPC.recycleRemove, (_e, ids: unknown) => recycleRemove(paths(ids)))
  ipcMain.handle(VEXA_IPC.recycleEmpty, async () => recycleRemove((await recycleList()).map((x) => x.id)))
  ipcMain.handle(VEXA_IPC.untrash, (_e, list: unknown) => untrash(paths(list)))
  ipcMain.handle(VEXA_IPC.usage, (e, root: unknown) => (isPath(root) ? usage(e.sender, root) : { error: 'Invalid path' }))
  ipcMain.handle(VEXA_IPC.duplicates, (e, root: unknown) => (isPath(root) ? duplicates(e.sender, root) : { error: 'Invalid path' }))
  ipcMain.on(VEXA_IPC.cancelScan, (e) => {
    const w = scans.get(e.sender.id)
    if (w) w.cancelled = true
  })
  ipcMain.handle(VEXA_IPC.folderSizes, (_e, list: unknown) => folderSizes(paths(list).slice(0, 50)))
  ipcMain.handle(VEXA_IPC.checksum, async (_e, p: unknown, algo: unknown) => {
    if (!isPath(p) || !(algo === 'sha256' || algo === 'sha1' || algo === 'md5')) return null
    try {
      return await fullHash(p, algo)
    } catch {
      return null
    }
  })
  ipcMain.handle(VEXA_IPC.git, (_e, d: unknown) => (isPath(d) && /^[a-z]:[\\/]/i.test(d) ? gitStatus(d) : null))
  ipcMain.handle(VEXA_IPC.terminal, (_e, d: unknown) => (isPath(d) ? openTerminal(d) : fail('Invalid path')))
  ipcMain.handle(VEXA_IPC.defaultFolders, () => defaultFoldersState())
  ipcMain.handle(VEXA_IPC.setDefaultFolders, (_e, on: unknown) => setDefaultFolders(on === true))
  ipcMain.handle(VEXA_IPC.compare, (_e, a: unknown, b: unknown) => (isPath(a) && isPath(b) ? compareFolders(a, b) : { rows: [], more: false }))
  ipcMain.handle(VEXA_IPC.recentFiles, (_e, max: unknown) => recentFiles(Math.min(Math.max(1, Number(max) || 20), 60)))
  ipcMain.handle(VEXA_IPC.readBytes, async (_e, p: unknown, max: unknown) => {
    if (!isPath(p)) return null
    const n = Math.min(Math.max(16, Number(max) || 4096), 256 * 1024)
    try {
      const h = await open(p, 'r')
      try {
        const buf = Buffer.alloc(n)
        const { bytesRead } = await h.read(buf, 0, n, 0)
        return new Uint8Array(buf.subarray(0, bytesRead))
      } finally {
        await h.close()
      }
    } catch {
      return null
    }
  })
  ipcMain.handle(VEXA_IPC.iconInfo, (_e, p: unknown) => (isPath(p) ? iconInfo(p) : { kind: null, current: '' }))
  ipcMain.handle(VEXA_IPC.iconsInFile, (_e, p: unknown) => (isPath(p) ? iconsInFile(p) : []))
  ipcMain.handle(VEXA_IPC.setIcon, (_e, p: unknown, loc: unknown) => (isPath(p) ? setIcon(p, typeof loc === 'string' && loc ? loc : null) : fail('Invalid path')))
  ipcMain.handle(VEXA_IPC.icons, async (_e, list: unknown) => {
    const out: Record<string, string | null> = {}
    if (!Array.isArray(list)) return out
    await Promise.all(
      list.slice(0, 300).map(async (it) => {
        if (it && typeof it === 'object' && isPath((it as { path: unknown }).path)) {
          const { path, isDir } = it as { path: string; isDir: unknown }
          out[path] = await iconOf(path, isDir === true)
        }
      })
    )
    return out
  })
}
