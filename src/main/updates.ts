import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater, type UpdateInfo } from 'electron-updater'
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { UPDATE_IPC, type UpdateState } from '@shared/updates'

/**
 * Updates from the project's GitHub Releases (electron-updater; the feed is set by "publish" in package.json).
 * Each Facet app is its own process, so one of them at a time (the one holding updates\owner.lock) checks by
 * itself: a little after start and every 6 hours. Nothing downloads until the person says so; the prompt shows
 * what's new, with Download and install, Later (a day) and Skip this version. A check from Settings works in any app.
 */

const FIRST_CHECK_MS = 20_000
const EVERY_MS = 6 * 3_600_000
const LATER_MS = 24 * 3_600_000
/** A non-owner looks this often for an owner that has quit. */
const TAKEOVER_MS = 30 * 60_000

const dir = (): string => join(app.getPath('appData'), 'Facet', 'updates')
const lockPath = (): string => join(dir(), 'owner.lock')
const prefsPath = (): string => join(dir(), 'prefs.json')

interface Prefs {
  /** A version the person chose to skip. */
  skipped?: string
  /** No prompt before this time (ms). */
  laterUntil?: number
}

function readPrefs(): Prefs {
  try {
    const p = JSON.parse(readFileSync(prefsPath(), 'utf8')) as Prefs
    return p && typeof p === 'object' ? p : {}
  } catch {
    return {}
  }
}

function writePrefs(p: Prefs): void {
  try {
    mkdirSync(dir(), { recursive: true })
    writeFileSync(prefsPath(), JSON.stringify(p))
  } catch {
    /* not saved: the prompt comes back next time */
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as { code?: string }).code === 'EPERM'
  }
}

let owner = false

/** Takes the lock if no living Facet process holds it. */
function takeLock(): boolean {
  if (owner) return true
  mkdirSync(dir(), { recursive: true })
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(lockPath(), 'wx')
      writeSync(fd, String(process.pid))
      closeSync(fd)
      owner = true
      return true
    } catch {
      let pid = 0
      try {
        pid = Number(readFileSync(lockPath(), 'utf8'))
      } catch {
        /* gone already */
      }
      if (pid && pid !== process.pid && alive(pid)) return false
      try {
        unlinkSync(lockPath())
      } catch {
        /* someone else took it over */
      }
    }
  }
  return false
}

function dropLock(): void {
  if (!owner) return
  owner = false
  try {
    if (Number(readFileSync(lockPath(), 'utf8')) === process.pid) unlinkSync(lockPath())
  } catch {
    /* already gone */
  }
}

let state: UpdateState = { status: 'idle', current: app.getVersion() }

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch }
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(UPDATE_IPC.changed, state)
}

/** Release notes as plain text (GitHub gives HTML); nothing from them is shown as HTML. */
function notesText(info: UpdateInfo): string {
  const raw = info.releaseNotes
  const html = Array.isArray(raw) ? raw.map((n) => `${n.version}\n${n.note ?? ''}`).join('\n\n') : (raw ?? '')
  return html
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000)
}

let quiet = true
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  autoUpdater.autoDownload = false
  // Once downloaded (only after "Download and install"), it also installs when the app is closed.
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = null
  // Testing only: a feed on this PC (http://127.0.0.1:port/) in place of GitHub. Anything else is ignored.
  const test = process.env.FACET_UPDATE_TEST_URL
  if (test && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(test)) autoUpdater.setFeedURL({ provider: 'generic', url: test })
  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: undefined }))
  autoUpdater.on('update-not-available', () => set({ status: 'none', checked: Date.now(), version: undefined, prompt: false }))
  autoUpdater.on('update-available', (info: UpdateInfo) => {
    const p = readPrefs()
    const putOff = quiet && (p.skipped === info.version || (p.laterUntil ?? 0) > Date.now())
    set({ status: 'available', version: info.version, notes: notesText(info), checked: Date.now(), prompt: !putOff })
  })
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.floor(p.percent), prompt: true }))
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => set({ status: 'ready', version: info.version, percent: 100, prompt: true }))
  autoUpdater.on('error', (err: Error) => {
    // A failed automatic check stays quiet (offline, GitHub down); one asked for says why.
    const wasDownloading = state.status === 'downloading'
    set({ status: 'error', error: friendly(err), prompt: wasDownloading || !quiet })
  })
}

function friendly(err: Error): string {
  const m = err.message || String(err)
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|net::ERR_INTERNET_DISCONNECTED|net::ERR_NAME_NOT_RESOLVED/i.test(m)) return "Can't reach GitHub. Check your connection."
  if (/404|latest\.yml|Cannot find/i.test(m)) return 'No release with an update file was found on GitHub yet.'
  if (/sha512|checksum/i.test(m)) return "The download didn't match its checksum, so it wasn't installed. Try again."
  return m.split('\n')[0].slice(0, 200)
}

async function check(asked: boolean): Promise<UpdateState> {
  if (!app.isPackaged) {
    set({ status: 'dev', prompt: false })
    return state
  }
  if (state.status === 'downloading' || state.status === 'ready' || state.status === 'checking') return state
  wire()
  quiet = !asked
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    set({ status: 'error', error: friendly(err as Error), prompt: asked })
  }
  return state
}

/** The Hub looks when its flyout opens (at most every 6 hours), without taking the job of checking on a timer. */
let lastQuiet = 0
export function quietCheck(): void {
  if (!app.isPackaged || Date.now() - lastQuiet < EVERY_MS || state.status !== 'idle' && state.status !== 'none' && state.status !== 'error') return
  lastQuiet = Date.now()
  void check(false)
}

export function setupUpdates(appId: string): void {
  ipcMain.handle(UPDATE_IPC.state, () => state)
  ipcMain.handle(UPDATE_IPC.check, () => check(true))
  ipcMain.handle(UPDATE_IPC.download, async () => {
    if (state.status !== 'available' && !(state.status === 'error' && state.version)) return state
    wire()
    set({ status: 'downloading', percent: 0, prompt: true, error: undefined })
    autoUpdater.downloadUpdate().catch((err: Error) => set({ status: 'error', error: friendly(err), prompt: true }))
    return state
  })
  ipcMain.handle(UPDATE_IPC.install, () => {
    if (state.status !== 'ready') return
    dropLock()
    // Silent install; the installer then starts this app again (it reads updates\relaunch and starts it directly).
    // Other open Facet apps are closed by the installer.
    try {
      mkdirSync(dir(), { recursive: true })
      writeFileSync(join(dir(), 'relaunch'), appId)
    } catch {
      /* it installs all the same; the app just doesn't reopen */
    }
    setImmediate(() => autoUpdater.quitAndInstall(true, false))
  })
  ipcMain.handle(UPDATE_IPC.later, () => {
    writePrefs({ ...readPrefs(), laterUntil: Date.now() + LATER_MS })
    set({ prompt: false })
    return state
  })
  ipcMain.handle(UPDATE_IPC.skip, () => {
    if (state.version) writePrefs({ ...readPrefs(), skipped: state.version, laterUntil: undefined })
    set({ prompt: false })
    return state
  })

  app.on('will-quit', dropLock)
  // The Hub runs all day in the tray, where an update prompt wouldn't be seen: the apps keep that job.
  if (!app.isPackaged || appId === 'hub') return
  let lastAuto = 0
  const auto = (): void => {
    // The owner checks every 6 hours; the others only look for a lock left behind.
    if (!takeLock() || Date.now() - lastAuto < EVERY_MS) return
    lastAuto = Date.now()
    void check(false)
  }
  setTimeout(auto, FIRST_CHECK_MS)
  setInterval(auto, TAKEOVER_MS)
}
