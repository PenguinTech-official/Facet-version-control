import { BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, type WebContents } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { FS_IPC, isHiddenName, type FileEntry, type FileStat, type ListResult, type OpResult } from '@shared/fs'
import { archiveFolderExists, listArchivePath, setupArchives } from './archive'
import { iconFile } from './icons'
import { setupJobs } from './jobs'
import { uniqueTarget, validName } from './paths'
import { deleteItems, trashItems } from './transfer'

/** File operations shared by the apps: listing (archives included, for Zyvera), pickers, open, rename, trash, drag out. */
const isHidden = isHiddenName

const isPath = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096
const paths = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isPath).slice(0, 10_000) : [])
const fail = (err: unknown): OpResult => ({ ok: false, error: err instanceof Error ? err.message.replace(/^\w+: /, '') : String(err) })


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
/** Lists a folder; an archive, or a folder inside one, is listed from the archive. */
async function list(dir: string, sender?: WebContents): Promise<ListResult> {
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      const inArchive = await listArchivePath(dir, sender)
      if (inArchive) return inArchive
    }
    return { path: dir, entries: [], error: code === 'EPERM' || code === 'EACCES' ? "You don't have permission to open this folder." : (err as Error).message }
  }
  try {
    const entries = (await entriesOf(dir, dirents.map((d) => ({ name: d.name, isLink: d.isSymbolicLink() })))).filter((e): e is FileEntry => !!e)
    return { path: dir, entries }
  } catch (err) {
    return { path: dir, entries: [], error: (err as Error).message }
  }
}

export function setupFs(): void {
  setupJobs()
  setupArchives()
  ipcMain.handle(FS_IPC.list, (e, dir: unknown) => (isPath(dir) ? list(dir, e.sender) : { path: '', entries: [], error: 'Invalid path' }))
  ipcMain.handle(FS_IPC.open, async (_e, p: unknown) => (isPath(p) ? (await shell.openPath(p)) || null : 'Invalid path'))
  // "Show in folder": Explorer opens on the file's folder with the file selected.
  ipcMain.on(FS_IPC.showInFolder, (_e, p: unknown) => {
    if (isPath(p) && existsSync(p)) shell.showItemInFolder(p)
  })
  // Recycle Bin, so it can be restored; a job with progress for many items.
  ipcMain.handle(FS_IPC.trash, (e, list: unknown): Promise<OpResult> => trashItems(e.sender, paths(list)))
  ipcMain.handle(FS_IPC.deleteForever, (e, list: unknown): Promise<OpResult> => deleteItems(e.sender, paths(list)))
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
  ipcMain.handle(FS_IPC.stat, async (_e, p: unknown): Promise<FileStat | null> => {
    if (!isPath(p)) return null
    try {
      const s = await stat(p)
      return { path: p, name: basename(p) || p, isDir: s.isDirectory(), size: s.size, modified: s.mtimeMs, created: s.birthtimeMs, accessed: s.atimeMs }
    } catch {
      return null
    }
  })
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
    e.sender.startDrag({ file: files[0], files, icon: nativeImage.createFromPath(iconFile('hub', 'png')).resize({ width: 32, height: 32 }) })
  })
  ipcMain.on(FS_IPC.copyPath, (_e, list: unknown) => clipboard.writeText(paths(list).join('\r\n')))
  ipcMain.handle(FS_IPC.exists, async (_e, p: unknown) => isPath(p) && (existsSync(p) || (await archiveFolderExists(p))))
}
