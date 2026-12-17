import { app, shell } from 'electron'
import { execFile } from 'node:child_process'
import { lstat, readdir, stat, statfs } from 'node:fs/promises'
import { basename, extname, join, parse } from 'node:path'
import type { OpResult, Properties } from '@shared/fs'
import { mappedDrives } from './network'
import { uniqueTarget } from './paths'

/** Properties, attributes, shortcuts and typed paths like %temp% for Vexa. */

const ATTRIB = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'attrib.exe')

function attrib(args: string[]): Promise<string> {
  return new Promise((resolve) => execFile(ATTRIB, args, { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? '' : out)))
}

/** Read-only and hidden, from attrib's letters ("A  SHR  C:\x"). */
async function readAttributes(p: string): Promise<{ readOnly: boolean; hidden: boolean }> {
  if (process.platform !== 'win32') return { readOnly: false, hidden: basename(p).startsWith('.') }
  const line = (await attrib([p])).split(/\r?\n/).find((l) => l.trim()) ?? ''
  const at = line.toLowerCase().indexOf(p.toLowerCase().slice(0, 3))
  const flags = at > 0 ? line.slice(0, at) : ''
  return { readOnly: /R/.test(flags), hidden: /H/.test(flags) }
}

export async function setAttributes(p: string, change: { readOnly?: boolean; hidden?: boolean }): Promise<OpResult> {
  if (process.platform !== 'win32') return { ok: false, error: 'Only on Windows' }
  const args: string[] = []
  if (typeof change.readOnly === 'boolean') args.push(change.readOnly ? '+R' : '-R')
  if (typeof change.hidden === 'boolean') args.push(change.hidden ? '+H' : '-H')
  if (!args.length) return { ok: true }
  await attrib([...args, p])
  const now = await readAttributes(p)
  const ok = (change.readOnly === undefined || now.readOnly === change.readOnly) && (change.hidden === undefined || now.hidden === change.hidden)
  return ok ? { ok: true } : { ok: false, error: "Windows didn't allow the change (the item may be protected)." }
}

/** Sizes and counts under a folder; stops after 300 000 items. Size on disk rounds each file up to the cluster. */
async function walk(dir: string, cluster: number, acc: { size: number; disk: number; files: number; folders: number; seen: number }): Promise<void> {
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  const files: string[] = []
  for (const d of dirents) {
    if (++acc.seen > 300_000) return
    if (d.isDirectory()) {
      acc.folders++
      await walk(join(dir, d.name), cluster, acc)
    } else files.push(join(dir, d.name))
  }
  for (let i = 0; i < files.length; i += 128) {
    const sizes = await Promise.all(files.slice(i, i + 128).map((f) => lstat(f).then((s) => s.size).catch(() => -1)))
    for (const n of sizes) {
      if (n < 0) continue
      acc.files++
      acc.size += n
      acc.disk += Math.ceil(n / cluster) * cluster
    }
  }
}

export async function properties(p: string): Promise<Properties | null> {
  let s
  try {
    s = await stat(p)
  } catch {
    return null
  }
  const root = parse(p).root
  const isDrive = s.isDirectory() && root.length > 0 && p.replace(/[\\/]+$/, '').length <= root.replace(/[\\/]+$/, '').length
  let cluster = 4096
  let drive: Properties['drive']
  try {
    const fsInfo = await statfs(root || p)
    cluster = fsInfo.bsize || 4096
    if (isDrive) {
      const remote = (await mappedDrives().catch(() => [])).find((d) => d.letter === root.slice(0, 2).toUpperCase())?.remote
      drive = { total: fsInfo.blocks * fsInfo.bsize, free: fsInfo.bavail * fsInfo.bsize, label: root.slice(0, 2), remote }
    }
  } catch {
    /* no size for this drive */
  }
  const out: Properties = {
    path: p,
    name: basename(p) || p,
    isDir: s.isDirectory(),
    drive,
    size: s.isDirectory() ? 0 : s.size,
    sizeOnDisk: s.isDirectory() ? 0 : Math.ceil(s.size / cluster) * cluster,
    files: 0,
    folders: 0,
    created: s.birthtimeMs,
    modified: s.mtimeMs,
    accessed: s.atimeMs,
    ...(await readAttributes(p))
  }
  if (s.isDirectory() && !isDrive) {
    const acc = { size: 0, disk: 0, files: 0, folders: 0, seen: 0 }
    await walk(p, cluster, acc)
    Object.assign(out, { size: acc.size, sizeOnDisk: acc.disk, files: acc.files, folders: acc.folders, partial: acc.seen > 300_000 })
  }
  if (extname(p).toLowerCase() === '.lnk' && process.platform === 'win32') {
    try {
      out.target = shell.readShortcutLink(p).target
    } catch {
      /* not a readable shortcut */
    }
  }
  return out
}

/** "Budget - Shortcut.lnk" next to each item (or in dir), like Explorer's Create shortcut. */
export function createShortcuts(targets: string[], dir: string | null): OpResult {
  if (process.platform !== 'win32') return { ok: false, error: 'Shortcuts are a Windows feature.' }
  const made: string[] = []
  for (const t of targets) {
    const where = dir ?? parse(t).dir
    const name = `${parse(t).name || t.slice(0, 1)} - Shortcut.lnk`
    const link = uniqueTarget(where, name)
    try {
      if (shell.writeShortcutLink(link, 'create', { target: t })) made.push(link)
    } catch {
      /* no permission here */
    }
  }
  if (!made.length) return { ok: false, error: dir ? "Couldn't create the shortcut here." : "Couldn't create a shortcut in this folder. Try the Desktop." }
  return { ok: true, paths: made }
}

/** Explorer's shell: names, for the ones people type. */
function shellFolder(name: string): string | null {
  const env = process.env
  const roaming = env.APPDATA ?? app.getPath('appData')
  const local = env.LOCALAPPDATA ?? join(app.getPath('home'), 'AppData', 'Local')
  const known: Record<string, string> = {
    desktop: app.getPath('desktop'),
    downloads: app.getPath('downloads'),
    personal: app.getPath('documents'),
    documents: app.getPath('documents'),
    'my pictures': app.getPath('pictures'),
    pictures: app.getPath('pictures'),
    'my music': app.getPath('music'),
    music: app.getPath('music'),
    'my video': app.getPath('videos'),
    videos: app.getPath('videos'),
    profile: app.getPath('home'),
    appdata: roaming,
    'local appdata': local,
    localappdata: local,
    'localappdatalow': join(app.getPath('home'), 'AppData', 'LocalLow'),
    startup: join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    programs: join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    'start menu': join(roaming, 'Microsoft', 'Windows', 'Start Menu'),
    sendto: join(roaming, 'Microsoft', 'Windows', 'SendTo'),
    recent: join(roaming, 'Microsoft', 'Windows', 'Recent'),
    templates: join(roaming, 'Microsoft', 'Windows', 'Templates'),
    fonts: join(env.SystemRoot ?? 'C:\\Windows', 'Fonts'),
    windows: env.SystemRoot ?? 'C:\\Windows',
    system: join(env.SystemRoot ?? 'C:\\Windows', 'System32'),
    programfiles: env.ProgramFiles ?? 'C:\\Program Files',
    programfilesx86: env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'common startup': join(env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    'common programs': join(env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    'common desktopdirectory': join(env.PUBLIC ?? 'C:\\Users\\Public', 'Desktop'),
    public: env.PUBLIC ?? 'C:\\Users\\Public',
    cache: join(local, 'Microsoft', 'Windows', 'INetCache'),
    history: join(local, 'Microsoft', 'Windows', 'History'),
    'quick launch': join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch'),
    'user pinned': join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned')
  }
  return known[name.toLowerCase()] ?? null
}

/**
 * What a typed address means, like Explorer's: %temp%\x and %APPDATA% (environment variables), shell:startup,
 * ~ for the home folder. Returns the path, or null when nothing needed expanding.
 */
export function resolveTyped(input: string): string | null {
  let s = input.trim().replace(/^"(.*)"$/, '$1')
  const shellName = /^shell:([^\\/]+)(.*)$/i.exec(s)
  if (shellName) {
    const base = shellFolder(shellName[1])
    if (!base) return null
    s = base + shellName[2]
  }
  if (s === '~' || /^~[\\/]/.test(s)) s = app.getPath('home') + s.slice(1)
  // Variables are matched without case, like Windows.
  s = s.replace(/%([^%\\/]+)%/g, (whole, name: string) => {
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
    return key ? (process.env[key] as string) : whole
  })
  if (s === input.trim()) return null
  return s
}
