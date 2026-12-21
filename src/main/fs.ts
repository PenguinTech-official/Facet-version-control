import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, type WebContents } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { access, lstat, mkdir, readdir, readFile, rename, stat, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { FS_IPC, isHiddenName, type FileEntry, type FileStat, type ListResult, type OpResult, type Place } from '@shared/fs'
import { archiveFolderExists, listArchivePath, setupArchives, splitArchivePath } from './archive'
import { iconFile } from './icons'
import { setupJobs } from './jobs'
import { isNetworkPath, listShares, mappedDrivesFast, setupNetwork } from './network'
import { splitUnc } from '@shared/network'
import { uniqueTarget, validName } from './paths'
import { officePreview } from './office'
import { OFFICE_IPC } from '@shared/office'
import { copyOrMove as transfer, deleteItems, trashItems } from './transfer'
import { createShortcuts, properties, resolveTyped, setAttributes } from './fileProps'
import { openShellDialog } from './winshell'
import { setupVexaTools } from './vexaTools'

/** File operations for the Files app (and file pickers for the Player and Editor). */

const isHidden = isHiddenName

const isPath = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096
const paths = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isPath).slice(0, 10_000) : [])
const fail = (err: unknown): OpResult => ({ ok: false, error: err instanceof Error ? err.message.replace(/^\w+: /, '') : String(err) })

/** Folders with more entries than this are listed in two steps: names first, then sizes and dates. */
const QUICK_LIST_OVER = 1500

/** One entry with its size and dates; null if it's gone or locked (system files). */
export async function entryOf(dir: string, name: string, isLink: boolean): Promise<FileEntry | null> {
  const full = join(dir, name)
  try {
    const s = await stat(full).catch(() => lstat(full))
    return {
      name,
      path: full,
      isDir: s.isDirectory(),
      size: s.isDirectory() ? 0 : s.size,
      modified: s.mtimeMs,
      created: s.birthtimeMs,
      ext: s.isDirectory() ? '' : extname(name).slice(1).toLowerCase(),
      hidden: isHidden(name),
      isLink
    }
  } catch {
    return null
  }
}

/** Stats in parallel batches: fast on big folders without opening thousands of handles at once. */
async function entriesOf(dir: string, items: { name: string; isLink: boolean }[]): Promise<(FileEntry | null)[]> {
  const out: (FileEntry | null)[] = []
  for (let i = 0; i < items.length; i += 256) out.push(...(await Promise.all(items.slice(i, i + 256).map((d) => entryOf(dir, d.name, d.isLink)))))
  return out
}

/**
 * Lists a folder. Windows makes every stat slow (about 60 µs a file, mostly the antivirus; a network round trip on
 * a shared folder), so a big or network folder comes back at once with names only (`partial`); the UI then asks
 * again with details for sizes and dates.
 */
async function list(dir: string, sender?: WebContents, details = false): Promise<ListResult> {
  // "\\server" alone isn't a folder: list the computer's shared folders, like Explorer.
  const unc = splitUnc(dir)
  if (unc && !unc.share) {
    const r = await listShares(unc.server)
    return { path: `\\\\${unc.server}`, entries: r.entries, error: r.error }
  }
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // An archive, or a folder inside one, is listed from the archive.
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      const inArchive = await listArchivePath(dir, sender)
      if (inArchive) return inArchive
    }
    return { path: dir, entries: [], error: code === 'EPERM' || code === 'EACCES' ? "You don't have permission to open this folder." : (err as Error).message }
  }
  try {
    // On another computer every stat is a round trip: names first there, whatever the size.
    if (!details && (dirents.length > QUICK_LIST_OVER || (dirents.length > 40 && isNetworkPath(dir)))) {
      const entries: FileEntry[] = []
      const links: { name: string; isLink: boolean }[] = []
      for (const d of dirents) {
        // Links and junctions need a stat to know if they're folders; there are few.
        if (d.isSymbolicLink()) links.push({ name: d.name, isLink: true })
        else {
          const isDir = d.isDirectory()
          entries.push({ name: d.name, path: join(dir, d.name), isDir, size: 0, modified: 0, created: 0, ext: isDir ? '' : extname(d.name).slice(1).toLowerCase(), hidden: isHidden(d.name), isLink: false })
        }
      }
      for (const e of await entriesOf(dir, links)) if (e) entries.push(e)
      return { path: dir, entries, partial: true }
    }
    const entries = (await entriesOf(dir, dirents.map((d) => ({ name: d.name, isLink: d.isSymbolicLink() })))).filter((e): e is FileEntry => !!e)
    return { path: dir, entries }
  } catch (err) {
    return { path: dir, entries: [], error: (err as Error).message }
  }
}

async function places(): Promise<Place[]> {
  const known: [Place['kind'], string, string][] = [
    ['home', 'Home', app.getPath('home')],
    ['desktop', 'Desktop', app.getPath('desktop')],
    ['documents', 'Documents', app.getPath('documents')],
    ['downloads', 'Downloads', app.getPath('downloads')],
    ['pictures', 'Pictures', app.getPath('pictures')],
    ['music', 'Music', app.getPath('music')],
    ['videos', 'Videos', app.getPath('videos')]
  ]
  const out: Place[] = known.filter(([, , p]) => existsSync(p)).map(([kind, name, path]) => ({ id: kind, kind, name, path }))

  let drives: string[] = []
  if (process.platform === 'win32') {
    // Checked at once and without blocking: a disconnected network drive can take seconds to say it's gone.
    const roots = ['A', ...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `${c}:\\`)
    const here = await Promise.all(roots.map((r) => Promise.race([access(r).then(() => true, () => false), new Promise<boolean>((ok) => setTimeout(() => ok(false), 1500))])))
    drives = roots.filter((_, i) => here[i])
  } else drives.push('/')
  // Mapped drives' names: from the cache, or skipped if net use is slow this time (the next call has them).
  const mapped = new Map((await mappedDrivesFast(400)).map((d) => [d.letter, d.remote]))
  // All drives at once: a slow one doesn't hold up the others.
  const found = await Promise.all(
    drives.map(async (root) => {
      const letter = root.slice(0, 2)
      const remote = mapped.get(letter.toUpperCase())
      const unc = remote ? splitUnc(remote) : null
      // Mapped drives are named like Explorer does: "media (\\nas) (Z:)".
      const name = process.platform !== 'win32' ? 'Computer' : unc ? `${unc.share ?? unc.server} (\\\\${unc.server}) (${letter})` : `Local Disk (${letter})`
      const place: Place = { id: root, kind: 'drive', name, path: root, remote }
      try {
        // Any drive can be slow to answer (a network drive whose computer is off, a waking USB disk).
        const s = await Promise.race([statfs(root), new Promise<never>((_, no) => setTimeout(() => no(new Error('slow')), remote ? 3000 : 1500))])
        place.total = s.blocks * s.bsize
        place.free = s.bavail * s.bsize
      } catch {
        /* removable drive without media */
      }
      return place
    })
  )
  return [...out, ...found]
}

async function copyOrMove(sender: WebContents, sources: string[], destDir: string, move: boolean): Promise<OpResult> {
  if (await splitArchivePath(destDir)) return fail('To put files in an archive, paste them inside it (ZIP, 7z, TAR and WIM).')
  return transfer(sender, sources, destDir, move)
}

async function folderSize(dir: string, budget = { n: 0 }): Promise<{ size: number; items: number }> {
  let size = 0
  let items = 0
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    return { size, items }
  }
  for (const d of dirents) {
    if (++budget.n > 200_000) break // stop on huge trees
    const full = join(dir, d.name)
    items++
    if (d.isDirectory()) {
      const sub = await folderSize(full, budget)
      size += sub.size
      items += sub.items
    } else {
      try {
        size += (await lstat(full)).size
      } catch {
        /* skip */
      }
    }
  }
  return { size, items }
}

/** Watched folders by "window id:slot" (Vexa watches one folder per tab). */
const watchers = new Map<string, FSWatcher>()
const cleanupAdded = new Set<number>()

/** More changes than this in one burst: the UI lists the whole folder again instead of the changed names. */
const MAX_CHANGED_NAMES = 300

/** Watches dir for the window's slot, replacing what that slot watched; an empty dir just stops watching. */
function watchDir(sender: WebContents, dir: string, slot: string): void {
  const key = `${sender.id}:${slot}`
  watchers.get(key)?.close()
  watchers.delete(key)
  if (!isPath(dir) || !existsSync(dir)) return
  let timer: NodeJS.Timeout | null = null
  // The names changed since the last message; null = unknown or too many (list everything again).
  let names: Set<string> | null = new Set()
  try {
    const w = watch(dir, (_event, filename) => {
      if (names && filename && !filename.includes('\\') && !filename.includes('/')) names.add(filename)
      else names = null
      if (names && names.size > MAX_CHANGED_NAMES) names = null
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        if (!sender.isDestroyed()) sender.send(FS_IPC.changed, dir, names ? [...names] : null)
        names = new Set()
      }, 200)
    })
    w.on('error', () => w.close())
    watchers.set(key, w)
    // One cleanup per window, not one per folder visited (that piled up listeners).
    if (!cleanupAdded.has(sender.id)) {
      const id = sender.id
      cleanupAdded.add(id)
      sender.once('destroyed', () => {
        for (const [k, w] of [...watchers]) {
          if (!k.startsWith(`${id}:`)) continue
          w.close()
          watchers.delete(k)
        }
        cleanupAdded.delete(id)
      })
    }
  } catch {
    /* folder can't be watched (network drives); the user can refresh */
  }
}

export function setupFs(): void {
  setupJobs()
  setupArchives()
  setupNetwork()
  setupVexaTools()
  ipcMain.handle(FS_IPC.list, (e, dir: unknown, details: unknown) => (isPath(dir) ? list(dir, e.sender, details === true) : { path: '', entries: [], error: 'Invalid path' }))
  // The given names in a folder, with sizes and dates (null for names that are gone): for live updates.
  ipcMain.handle(FS_IPC.entries, (_e, dir: unknown, names: unknown) =>
    isPath(dir) && Array.isArray(names) ? entriesOf(dir, names.filter((n): n is string => validName(n)).slice(0, 5000).map((name) => ({ name, isLink: false }))) : []
  )
  ipcMain.handle(FS_IPC.places, () => places())
  ipcMain.handle(FS_IPC.open, async (_e, p: unknown) => (isPath(p) ? (await shell.openPath(p)) || null : 'Invalid path'))
  // Recycle Bin, so it can be restored; a job with progress for many items.
  ipcMain.handle(FS_IPC.trash, (e, list: unknown): Promise<OpResult> => trashItems(e.sender, paths(list)))
  ipcMain.handle(FS_IPC.deleteForever, (e, list: unknown): Promise<OpResult> => deleteItems(e.sender, paths(list)))
  ipcMain.handle(FS_IPC.properties, (_e, p: unknown) => (isPath(p) ? properties(p) : null))
  ipcMain.handle(FS_IPC.setAttributes, (_e, p: unknown, change: unknown) =>
    isPath(p) && change && typeof change === 'object' ? setAttributes(p, change as { readOnly?: boolean; hidden?: boolean }) : fail('Invalid path')
  )
  ipcMain.handle(FS_IPC.shortcut, (_e, list: unknown, dir: unknown) => createShortcuts(paths(list), isPath(dir) ? dir : null))
  ipcMain.handle(FS_IPC.resolve, (_e, input: unknown) => (typeof input === 'string' && input.length < 4096 ? resolveTyped(input) : null))
  ipcMain.on(FS_IPC.shellDialog, (_e, kind: unknown, p: unknown) => {
    if ((kind === 'format' || kind === 'properties') && isPath(p) && existsSync(p)) openShellDialog(kind, p)
  })
  // Windows' own "Open with" dialog ("Choose another app").
  ipcMain.on(FS_IPC.openWith, (_e, p: unknown) => {
    if (isPath(p) && existsSync(p) && process.platform === 'win32') spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', p], { detached: true, stdio: 'ignore' }).unref()
  })
  ipcMain.handle(FS_IPC.rename, async (_e, p: unknown, name: unknown): Promise<OpResult> => {
    if (!isPath(p) || !validName(name)) return { ok: false, error: 'That name isn\'t allowed. Names can\'t contain \\ / : * ? " < > |' }
    const target = join(dirname(p), name)
    if (target.toLowerCase() !== p.toLowerCase() && existsSync(target)) return { ok: false, error: `"${name}" already exists.` }
    try {
      await rename(p, target)
      return { ok: true, paths: [target] }
    } catch (err) {
      return fail(err)
    }
  })
  ipcMain.handle(FS_IPC.mkdir, async (_e, dir: unknown, name: unknown): Promise<OpResult> => {
    if (!isPath(dir) || !validName(name)) return { ok: false, error: 'That name isn\'t allowed.' }
    const target = uniqueTarget(dir, name)
    try {
      await mkdir(target)
      return { ok: true, paths: [target] }
    } catch (err) {
      return fail(err)
    }
  })
  ipcMain.handle(FS_IPC.newFile, async (_e, dir: unknown, name: unknown, content?: unknown): Promise<OpResult> => {
    if (!isPath(dir) || !validName(name)) return { ok: false, error: 'That name isn\'t allowed.' }
    const target = uniqueTarget(dir, name)
    try {
      // Content: text or a link dropped from another app.
      await writeFile(target, typeof content === 'string' ? content.slice(0, 16 * 1024 * 1024) : '', { flag: 'wx' })
      return { ok: true, paths: [target] }
    } catch (err) {
      return fail(err)
    }
  })
  ipcMain.handle(FS_IPC.copy, (e, list: unknown, dest: unknown) => (isPath(dest) ? copyOrMove(e.sender, paths(list), dest, false) : fail('Invalid destination')))
  ipcMain.handle(FS_IPC.move, (e, list: unknown, dest: unknown) => (isPath(dest) ? copyOrMove(e.sender, paths(list), dest, true) : fail('Invalid destination')))
  ipcMain.handle(FS_IPC.stat, async (_e, p: unknown): Promise<FileStat | null> => {
    if (!isPath(p)) return null
    try {
      const s = await stat(p)
      return { path: p, name: basename(p) || p, isDir: s.isDirectory(), size: s.size, modified: s.mtimeMs, created: s.birthtimeMs, accessed: s.atimeMs }
    } catch {
      return null
    }
  })
  ipcMain.handle(FS_IPC.folderSize, (_e, p: unknown) => (isPath(p) ? folderSize(p) : { size: 0, items: 0 }))
  ipcMain.handle(OFFICE_IPC.preview, (_e, p: unknown, sheet: unknown) => (isPath(p) ? officePreview(p, typeof sheet === 'number' ? sheet : 0) : { kind: 'error', error: 'Invalid path' }))
  ipcMain.handle(FS_IPC.readText, async (_e, p: unknown, max: unknown) => {
    if (!isPath(p)) return null
    const limit = typeof max === 'number' ? Math.min(max, 2_000_000) : 200_000
    try {
      const s = await stat(p)
      if (s.isDirectory()) return null
      const buf = (await readFile(p)).subarray(0, limit)
      if (buf.includes(0)) return null // binary file
      return { text: buf.toString('utf8'), truncated: s.size > limit }
    } catch {
      return null
    }
  })
  ipcMain.on(FS_IPC.watch, (e, dir: unknown, slot: unknown) => watchDir(e.sender, typeof dir === 'string' ? dir : '', typeof slot === 'string' && slot.length < 64 ? slot : ''))
  ipcMain.handle(FS_IPC.pickFiles, async (e, opts: { folders?: boolean; multi?: boolean; filters?: { name: string; extensions: string[] }[] } = {}) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const props: ('openFile' | 'openDirectory' | 'multiSelections')[] = [opts.folders ? 'openDirectory' : 'openFile']
    if (opts.multi) props.push('multiSelections')
    const res = win ? await dialog.showOpenDialog(win, { properties: props, filters: opts.filters }) : await dialog.showOpenDialog({ properties: props })
    return res.canceled ? [] : res.filePaths
  })
  ipcMain.on(FS_IPC.startDrag, (e, list: unknown) => {
    const files = paths(list).filter((p) => existsSync(p))
    if (!files.length) return
    // Drag files out of Facet into Explorer, mail, chat apps...
    e.sender.startDrag({ file: files[0], files, icon: nativeImage.createFromPath(iconFile('files', 'png')).resize({ width: 32, height: 32 }) })
  })
  ipcMain.on(FS_IPC.copyPath, (_e, list: unknown) => clipboard.writeText(paths(list).join('\r\n')))
  ipcMain.handle(FS_IPC.exists, async (_e, p: unknown) => isPath(p) && (existsSync(p) || (await archiveFolderExists(p))))
}
