import { app, ipcMain, shell, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileEntry, OpResult } from '@shared/fs'
import { NET_IPC, splitUnc, type MapOptions, type NetDrive, type NetPlace, type NetworkInfo } from '@shared/network'

/**
 * Network places for Vexa, through Windows' own tools: `net use` (mapped drives), `net view` (a computer's
 * shared folders) and the shell's Network folder (computers Windows found, which can take half a minute).
 */

function run(cmd: string, args: string[], timeout = 15000): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) =>
    execFile(cmd, args, { windowsHide: true, timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (error, out, err) =>
      done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(out), err: String(err) })
    )
  )
}

/** "System error 53 has occurred.\n\nThe network path was not found." → "The network path was not found." */
function netError(text: string, fallback: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^System error \d+/i.test(l) && !/^More help is available/i.test(l) && !/^NET HELPMSG/i.test(l))
  return lines[0] ?? fallback
}

// ---------- mapped drives ----------

/** Mapped drives from `net use`. */
export async function mappedDrives(): Promise<NetDrive[]> {
  if (process.platform !== 'win32') return []
  const { out } = await run('net.exe', ['use'], 8000)
  const drives: NetDrive[] = []
  for (const line of out.split(/\r?\n/)) {
    // "OK           Z:        \\nas\media                 Microsoft Windows Network" (status words are translated)
    const m = /^\s*(\S*?)\s*([A-Za-z]:)\s+(\\\\.+?)(?:\s{2,}\S.*)?$/.exec(line)
    if (!m) continue
    const letter = m[2].toUpperCase()
    drives.push({ letter, remote: m[3].trim(), online: existsSync(`${letter}\\`) })
  }
  await Promise.all(
    drives.map(async (d) => {
      if (!d.online) return
      try {
        const s = await Promise.race([statfs(`${d.letter}\\`), new Promise<never>((_, no) => setTimeout(() => no(new Error('slow')), 3000))])
        d.total = s.blocks * s.bsize
        d.free = s.bavail * s.bsize
      } catch {
        /* slow or gone: no size */
      }
    })
  )
  return drives
}

/** net use is slow (a process, then each drive's size): its last answer, under 30 s old, comes back at once. */
let driveCache: { at: number; list: NetDrive[] } | null = null
let driveLoad: Promise<NetDrive[]> | null = null

function loadDrives(): Promise<NetDrive[]> {
  driveLoad ??= mappedDrives()
    .then((list) => {
      driveCache = { at: Date.now(), list }
      return list
    })
    .finally(() => (driveLoad = null))
  return driveLoad
}

/**
 * Mapped drives from the cache (refreshed behind when older than 30 s). The first time, waits at most
 * waitMs and then answers without them rather than hold up the window.
 */
export async function mappedDrivesFast(waitMs = Infinity): Promise<NetDrive[]> {
  if (driveCache) {
    if (Date.now() - driveCache.at > 30_000) void loadDrives().catch(() => undefined)
    return driveCache.list
  }
  const load = loadDrives().catch(() => [] as NetDrive[])
  return waitMs === Infinity ? load : Promise.race([load, new Promise<NetDrive[]>((r) => setTimeout(() => r([]), waitMs))])
}

/** Is p on another computer: a \\server path, or a mapped drive letter (as last seen)? */
export function isNetworkPath(p: string): boolean {
  if (splitUnc(p)) return true
  const letter = /^([a-z]:)/i.exec(p)?.[1]?.toUpperCase()
  return !!letter && !!driveCache?.list.some((d) => d.letter === letter)
}

/** Drive letters that aren't used (Z: first, like Windows). */
export function freeLetters(): string[] {
  const out: string[] = []
  for (let c = 90; c >= 68; c--) {
    const l = `${String.fromCharCode(c)}:`
    if (!existsSync(`${l}\\`)) out.push(l)
  }
  return out
}

async function mapDrive(letter: string, remote: string, opts: MapOptions): Promise<OpResult> {
  if (!/^[D-Z]:$/i.test(letter)) return { ok: false, error: 'Pick a drive letter.' }
  const unc = splitUnc(remote)
  if (!unc?.share) return { ok: false, error: 'Type a shared folder like \\\\computer\\folder.' }
  const args = ['use', letter.toUpperCase(), remote.replace(/[\\/]+$/, '')]
  if (opts.user) args.push(opts.password ?? '', `/user:${opts.user}`)
  args.push(`/persistent:${opts.persistent ? 'yes' : 'no'}`)
  const r = await run('net.exe', args, 60000)
  driveCache = null
  if (r.code !== 0) return { ok: false, error: netError(r.err || r.out, "Couldn't connect to that folder.") }
  await remember({ name: unc.server.toUpperCase(), path: `\\\\${unc.server}`, source: 'saved' })
  return { ok: true, paths: [`${letter.toUpperCase()}\\`] }
}

async function disconnect(letter: string): Promise<OpResult> {
  if (!/^[A-Z]:$/i.test(letter)) return { ok: false, error: 'Invalid drive.' }
  const r = await run('net.exe', ['use', letter.toUpperCase(), '/delete', '/y'])
  driveCache = null
  return r.code === 0 ? { ok: true } : { ok: false, error: netError(r.err || r.out, "Couldn't disconnect the drive.") }
}

// ---------- a computer's shared folders ----------

/** Computers `net view` can't list (seen this session): go straight to the shell for them. */
const viaShell = new Set<string>()

/** The shared folders of \\server, as folder entries (hidden $ shares left out, like Explorer). */
export async function listShares(server: string): Promise<{ entries: FileEntry[]; error?: string }> {
  const share = (name: string): FileEntry => ({ name, path: `\\\\${server}\\${name}`, isDir: true, size: 0, modified: 0, created: 0, ext: '', hidden: false, isLink: false })
  const r = viaShell.has(server.toLowerCase()) ? { code: 1, out: '', err: '' } : await run('net.exe', ['view', `\\\\${server}`], 30000)
  if (r.code !== 0) {
    // Not an SMB server Windows' `net view` knows (VMware's \\vmware-host, some NAS boxes): ask the shell, like Explorer.
    const safe = server.replace(/'/g, "''")
    const sh = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8; $f=(New-Object -ComObject Shell.Application).NameSpace('\\\\${safe}'); if ($f) { $f.Items() | ForEach-Object { $_.Name } }`],
      30000
    )
    const names = sh.out.split(/\r?\n/).map((l) => l.trim()).filter((n) => n && !n.endsWith('$'))
    if (!names.length) return { entries: [], error: netError(r.err || r.out, `Couldn't reach ${server}.`) }
    viaShell.add(server.toLowerCase())
    void remember({ name: server.toUpperCase(), path: `\\\\${server}`, source: 'saved' })
    return { entries: names.map(share) }
  }
  const entries: FileEntry[] = []
  let table = false
  for (const line of r.out.split(/\r?\n/)) {
    if (/^-{10,}/.test(line)) {
      table = true
      continue
    }
    if (!table || !line.trim()) continue
    // "media        Disk           Movies and music" — names can hold single spaces; columns are 2+ apart.
    const cols = line.split(/\s{2,}/)
    if (cols.length < 2) continue
    const [name, type] = cols
    if (/ipc|print|druck|impr|stamp/i.test(type)) continue // printers and IPC aren't folders (type names are translated)
    entries.push(share(name))
  }
  void remember({ name: server.toUpperCase(), path: `\\\\${server}`, source: 'saved' })
  return { entries }
}

// ---------- saved places (visited computers, "Add location") ----------

const savedFile = (): string => join(app.getPath('userData'), 'network.json')
let saved: NetPlace[] | null = null

async function loadSaved(): Promise<NetPlace[]> {
  if (saved) return saved
  try {
    const v = JSON.parse(await readFile(savedFile(), 'utf8')) as NetPlace[]
    saved = Array.isArray(v) ? v.filter((p) => typeof p?.path === 'string' && splitUnc(p.path)) : []
  } catch {
    saved = []
  }
  return saved
}

async function remember(p: NetPlace): Promise<void> {
  const list = await loadSaved()
  if (list.some((x) => x.path.toLowerCase() === p.path.toLowerCase())) return
  list.push(p)
  await writeFile(savedFile(), JSON.stringify(list, null, 1)).catch(() => undefined)
}

async function forget(path: string): Promise<void> {
  const list = await loadSaved()
  saved = list.filter((x) => x.path.toLowerCase() !== path.toLowerCase())
  await writeFile(savedFile(), JSON.stringify(saved, null, 1)).catch(() => undefined)
}

/** Explorer's "Add a network location" shortcuts (%APPDATA%\Microsoft\Windows\Network Shortcuts). */
async function explorerShortcuts(): Promise<NetPlace[]> {
  const dir = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Network Shortcuts')
  const out: NetPlace[] = []
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    for (const lnk of [join(dir, name, 'target.lnk'), join(dir, name)]) {
      try {
        if (!lnk.toLowerCase().endsWith('.lnk')) continue
        const target = shell.readShortcutLink(lnk).target
        if (target) out.push({ name: name.replace(/\.lnk$/i, ''), path: target, source: 'shortcut' })
        break
      } catch {
        /* not a shortcut */
      }
    }
  }
  return out
}

// ---------- computers Windows finds ----------

let found: NetPlace[] = []
let foundLoaded = false
let discovering: Promise<void> | null = null
/** What Windows found last time (it takes half a minute): shown at once, then brought up to date. */
const foundFile = (): string => join(app.getPath('userData'), 'network-found.json')
async function loadFound(): Promise<void> {
  if (foundLoaded) return
  foundLoaded = true
  try {
    const v = JSON.parse(await readFile(foundFile(), 'utf8')) as NetPlace[]
    if (Array.isArray(v) && !found.length) found = v.filter((p) => typeof p?.path === 'string' && /^\\\\[^\\]+$/.test(p.path)).map((p) => ({ name: String(p.name), path: p.path, source: 'found' as const }))
  } catch {
    /* none yet */
  }
}
let discoveredAt = 0
/** Finding computers again after this long (Windows' discovery takes up to half a minute). */
const REDISCOVER_MS = 5 * 60 * 1000

/** Asks the shell's Network folder (what Explorer shows); tells the window when it's done. */
function discover(sender: WebContents): void {
  if (discovering || Date.now() - discoveredAt < REDISCOVER_MS || process.platform !== 'win32') return
  const script =
    "$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Shell.Application).NameSpace(18).Items() | ForEach-Object { $_.Path }"
  discovering = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 90000).then(async (r) => {
    found = r.out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^\\\\[^\\]+$/.test(l))
      .map((path) => ({ name: path.slice(2).toUpperCase(), path, source: 'found' as const }))
    discoveredAt = Date.now()
    discovering = null
    await writeFile(foundFile(), JSON.stringify(found)).catch(() => undefined)
    if (!sender.isDestroyed()) sender.send(NET_IPC.changed, await info(false))
  })
}

async function info(search: boolean, sender?: WebContents): Promise<NetworkInfo> {
  await loadFound()
  if (search && sender) discover(sender)
  // From the cache when there is one; a fresh answer is sent with onChanged once it comes.
  const stale = !!driveCache && Date.now() - driveCache.at > 30_000
  const [drives, mine, shortcuts] = await Promise.all([mappedDrivesFast(), loadSaved(), explorerShortcuts()])
  if (stale && sender) void loadDrives().then(async () => !sender.isDestroyed() && sender.send(NET_IPC.changed, await info(false)), () => undefined)
  const all = [...found, ...mine, ...shortcuts]
  const seen = new Set<string>()
  const computers: NetPlace[] = []
  const locations: NetPlace[] = []
  for (const p of all) {
    const key = p.path.toLowerCase().replace(/[\\/]+$/, '')
    if (seen.has(key)) continue
    seen.add(key)
    const unc = splitUnc(p.path)
    if (unc && !unc.share) computers.push(p)
    else locations.push(p)
  }
  computers.sort((a, b) => a.name.localeCompare(b.name))
  return { drives, computers, locations, searching: !!discovering }
}

export function setupNetwork(): void {
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 1024
  ipcMain.handle(NET_IPC.info, (e, search: unknown) => info(search === true, e.sender))
  ipcMain.handle(NET_IPC.freeLetters, () => freeLetters())
  ipcMain.handle(NET_IPC.map, (_e, letter: unknown, remote: unknown, opts: unknown) => {
    if (!isStr(letter) || !isStr(remote)) return { ok: false, error: 'Pick a drive and a folder.' }
    const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>
    return mapDrive(letter, remote.trim(), {
      persistent: o.persistent !== false,
      user: isStr(o.user) ? o.user : undefined,
      password: typeof o.password === 'string' ? o.password : undefined
    })
  })
  ipcMain.handle(NET_IPC.disconnect, (_e, letter: unknown) => (isStr(letter) ? disconnect(letter) : { ok: false, error: 'Invalid drive.' }))
  ipcMain.handle(NET_IPC.save, async (_e, path: unknown): Promise<OpResult> => {
    if (!isStr(path)) return { ok: false, error: 'Type a location like \\\\computer or \\\\computer\\folder.' }
    const p = path.trim().replace(/\//g, '\\').replace(/\\+$/, '')
    const unc = splitUnc(p)
    if (!unc) return { ok: false, error: 'Type a location like \\\\computer or \\\\computer\\folder.' }
    await remember({ name: unc.share ? `${unc.share} on ${unc.server.toUpperCase()}` : unc.server.toUpperCase(), path: p, source: 'saved' })
    return { ok: true, paths: [p] }
  })
  ipcMain.handle(NET_IPC.forget, (_e, path: unknown) => (isStr(path) ? forget(path) : undefined))
}
