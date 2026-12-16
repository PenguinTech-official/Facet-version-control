import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { isHiddenName } from '@shared/fs'
import { AUDIO_EXTS } from '@shared/media'
import { MUSIC_IPC, type LibraryState, type Playlist, type Track } from '@shared/music'
import { JsonFile } from './jsonFile'
import { ffprobePath } from './media'

/**
 * Sonora's library: every audio file under the music folders, with its tags (read by FFprobe) and album art.
 * Tags are kept in library.json and read again only for new or changed files, so later starts are quick.
 */

/** Files read at once (each one is an FFprobe process). */
const PROBE_PARALLEL = 6
/** Image files used as album art when the music files have none inside. */
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'albumartsmall']
const COVER_EXTS = ['.jpg', '.jpeg', '.png', '.webp']

let folders: string[] = []
const tracks = new Map<string, Track>()
let scanning: LibraryState['scanning'] = null
let scanRun = 0
let playlists: Playlist[] = []

const libraryFile = new JsonFile('library.json', () => ({ folders, tracks: [...tracks.values()] }), 2000)
const playlistFile = new JsonFile('playlists.json', () => playlists, 500)

const keyOf = (p: string): string => resolve(p).toLowerCase()
const state = (): LibraryState => ({ folders, tracks: [...tracks.values()], scanning })

function broadcast(): void {
  const s = state()
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(MUSIC_IPC.changed, s)
}

// ---------- reading one file ----------

function ffprobe(path: string): Promise<string> {
  return new Promise((done, failed) =>
    execFile(
      ffprobePath(),
      ['-v', 'error', '-print_format', 'json', '-show_entries', 'format=duration:format_tags:stream=codec_type:stream_disposition=attached_pic', path],
      { windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 },
      (err, out) => (err ? failed(err) : done(out))
    )
  )
}

/** The first number in "3/12" or "03". */
const num = (v: string | undefined): number => Number(/\d+/.exec(v ?? '')?.[0] ?? 0) || 0

const folderCovers = new Map<string, string>()
async function folderCover(dir: string): Promise<string> {
  const known = folderCovers.get(dir)
  if (known !== undefined) return known
  let found = ''
  try {
    const names = await readdir(dir)
    const lower = new Map(names.map((n) => [n.toLowerCase(), n]))
    outer: for (const n of COVER_NAMES) {
      for (const e of COVER_EXTS) {
        const hit = lower.get(n + e)
        if (hit) {
          found = join(dir, hit)
          break outer
        }
      }
    }
    // Windows Media Player's "AlbumArt_{...}_Large.jpg"
    if (!found) {
      const wmp = names.find((n) => /^albumart_.*_large\.jpg$/i.test(n))
      if (wmp) found = join(dir, wmp)
    }
  } catch {
    /* unreadable folder */
  }
  folderCovers.set(dir, found)
  return found
}

export async function readTrack(path: string, st?: { mtimeMs: number; size: number }): Promise<Track> {
  const s = st ?? (await stat(path))
  const name = basename(path, extname(path))
  let tags: Record<string, string> = {}
  let duration = 0
  let picture = false
  try {
    const data = JSON.parse(await ffprobe(path)) as {
      format?: { duration?: string; tags?: Record<string, string> }
      streams?: { codec_type?: string; disposition?: { attached_pic?: number } }[]
    }
    // Tag names differ by format (TITLE, title, ©nam is already "title"): look them up without case.
    tags = Object.fromEntries(Object.entries(data.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
    duration = Number(data.format?.duration) || 0
    picture = (data.streams ?? []).some((x) => x.codec_type === 'video' && x.disposition?.attached_pic === 1)
  } catch {
    /* unreadable: file name only */
  }
  // "01 - Artist - Title" when there are no tags.
  const guess = /^(?:\d+[\s._-]+)?(?:(.+?)\s+-\s+)?(.+)$/.exec(name)
  const artist = tags.artist || tags.album_artist || tags.albumartist || guess?.[1] || ''
  return {
    path,
    title: tags.title || guess?.[2] || name,
    artist,
    album: tags.album || basename(dirname(path)),
    albumArtist: tags.album_artist || tags.albumartist || tags['album artist'] || artist,
    track: num(tags.track ?? tags.tracknumber),
    disc: num(tags.disc ?? tags.discnumber),
    year: num(tags.date ?? tags.year),
    genre: tags.genre || '',
    duration,
    cover: picture ? path : await folderCover(dirname(path)),
    mtime: s.mtimeMs,
    size: s.size
  }
}

// ---------- scanning the folders ----------

async function walk(dir: string, out: { path: string; mtimeMs: number; size: number }[], budget: { n: number }): Promise<void> {
  let list
  try {
    list = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const d of list) {
    if (++budget.n > 400_000 || isHiddenName(d.name)) continue
    const full = join(dir, d.name)
    if (d.isDirectory()) await walk(full, out, budget)
    else if (d.isFile() && AUDIO_EXTS.includes(extname(d.name).slice(1).toLowerCase())) {
      try {
        const s = await stat(full)
        out.push({ path: full, mtimeMs: s.mtimeMs, size: s.size })
      } catch {
        /* gone */
      }
    }
  }
}

/** Finds new, changed and removed files; reads tags for the new and changed ones (sending progress). */
async function scan(): Promise<void> {
  const run = ++scanRun
  const found: { path: string; mtimeMs: number; size: number }[] = []
  for (const f of folders) await walk(f, found, { n: 0 })
  if (run !== scanRun) return
  const seen = new Set(found.map((f) => keyOf(f.path)))
  let removed = false
  for (const k of [...tracks.keys()]) {
    if (!seen.has(k)) {
      tracks.delete(k)
      removed = true
    }
  }
  const todo = found.filter((f) => {
    const t = tracks.get(keyOf(f.path))
    return !t || t.mtime !== f.mtimeMs || t.size !== f.size
  })
  folderCovers.clear()
  if (!todo.length) {
    if (removed) libraryFile.save()
    scanning = null
    return broadcast()
  }
  scanning = { done: 0, total: todo.length }
  broadcast()
  let next = 0
  let last = Date.now()
  const worker = async (): Promise<void> => {
    while (next < todo.length && run === scanRun) {
      const f = todo[next++]
      tracks.set(keyOf(f.path), await readTrack(f.path, f))
      scanning = { done: (scanning?.done ?? 0) + 1, total: todo.length }
      // The window gets the library every second while reading, so songs appear as they're found.
      if (Date.now() - last > 1000) {
        last = Date.now()
        broadcast()
      }
    }
  }
  await Promise.all(Array.from({ length: PROBE_PARALLEL }, worker))
  if (run !== scanRun) return
  scanning = null
  libraryFile.save()
  broadcast()
}

function load(): void {
  const saved = libraryFile.read() as { folders?: unknown; tracks?: unknown } | undefined
  folders = Array.isArray(saved?.folders) ? saved.folders.filter((f): f is string => typeof f === 'string') : [app.getPath('music')]
  if (Array.isArray(saved?.tracks)) for (const t of saved.tracks as Track[]) if (typeof t?.path === 'string') tracks.set(keyOf(t.path), t)
  const pl = playlistFile.read()
  playlists = Array.isArray(pl) ? (pl as Playlist[]).filter((p) => typeof p?.id === 'string' && Array.isArray(p.paths)) : []
}

// ---------- the small player ----------

const fullBounds = new Map<number, Electron.Rectangle>()

function setMini(sender: WebContents, on: boolean): void {
  const win = BrowserWindow.fromWebContents(sender)
  if (!win) return
  if (on) {
    if (win.isMaximized()) win.unmaximize()
    fullBounds.set(win.id, win.getBounds())
    win.setMinimumSize(320, 132)
    const b = win.getBounds()
    win.setBounds({ x: b.x + b.width - 380, y: b.y, width: 380, height: 132 })
    win.setAlwaysOnTop(true, 'floating')
  } else {
    win.setAlwaysOnTop(false)
    win.setMinimumSize(480, 320)
    const b = fullBounds.get(win.id)
    if (b) win.setBounds(b)
  }
}

export function setupMusic(): void {
  load()
  setTimeout(() => void scan(), 300)
  ipcMain.handle(MUSIC_IPC.library, () => state())
  ipcMain.on(MUSIC_IPC.rescan, () => void scan())
  ipcMain.handle(MUSIC_IPC.addFolder, async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const r = win ? await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Add a music folder' }) : null
    const dir = r && !r.canceled ? r.filePaths[0] : null
    if (dir && !folders.some((f) => keyOf(f) === keyOf(dir))) {
      folders = [...folders, dir]
      libraryFile.save()
      void scan()
    }
    return state()
  })
  ipcMain.handle(MUSIC_IPC.removeFolder, (_e, dir: unknown) => {
    if (typeof dir === 'string') {
      folders = folders.filter((f) => keyOf(f) !== keyOf(dir))
      libraryFile.save()
      void scan()
    }
    return state()
  })
  ipcMain.handle(MUSIC_IPC.read, async (_e, paths: unknown) => {
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && existsSync(p)).slice(0, 2000) : []
    const out: Track[] = []
    for (const p of list) out.push(tracks.get(keyOf(p)) ?? (await readTrack(p).catch(() => null)) ?? ({ path: p, title: basename(p), artist: '', album: '', albumArtist: '', track: 0, disc: 0, year: 0, genre: '', duration: 0, cover: '', mtime: 0, size: 0 } as Track))
    return out
  })
  ipcMain.handle(MUSIC_IPC.playlists, () => playlists)
  ipcMain.handle(MUSIC_IPC.savePlaylist, (_e, p: unknown) => {
    const v = p as Partial<Playlist> | null
    if (!v || typeof v.name !== 'string' || !Array.isArray(v.paths)) return playlists
    const clean: Playlist = { id: typeof v.id === 'string' && v.id ? v.id : randomBytes(6).toString('hex'), name: v.name.trim().slice(0, 120) || 'Playlist', paths: v.paths.filter((x): x is string => typeof x === 'string').slice(0, 20_000) }
    playlists = playlists.some((x) => x.id === clean.id) ? playlists.map((x) => (x.id === clean.id ? clean : x)) : [...playlists, clean]
    playlistFile.save()
    return playlists
  })
  ipcMain.handle(MUSIC_IPC.deletePlaylist, (_e, id: unknown) => {
    playlists = playlists.filter((x) => x.id !== id)
    playlistFile.save()
    return playlists
  })
  ipcMain.on(MUSIC_IPC.mini, (e, on: unknown) => setMini(e.sender, on === true))
}
