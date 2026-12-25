import { app, BrowserWindow, ipcMain, Menu, nativeTheme, protocol, screen, shell } from 'electron'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { APPS, IPC, isAppId, type AppId, type LaunchInfo, type WindowControl, type WindowView } from '@shared/types'
import { iconFile } from './icons'
import { JsonFile } from './jsonFile'
import { parseArgs } from './launch'
import { flushSettings, getSettings, loadSettings, onSettingsChange, updateSettings } from './settings'

/**
 * Facet is several apps sharing one install. Every launch is told which app it is
 * (`--app=player`), and from then on behaves as that app only: its own name, data
 * folder, taskbar group, icon, single-instance lock and features.
 */

const TITLE_BAR_HEIGHT = 40
const args = parseArgs(process.argv)
const appId: AppId = args.app ?? 'browser'
const info = APPS[appId]

/** Default window sizes per app. */
const SIZES: Record<AppId, [number, number]> = {
  browser: [1280, 820],
  player: [1024, 640],
  editor: [1200, 800],
  images: [1100, 760],
  pdf: [1000, 900],
  archiver: [1100, 720],
  music: [1060, 700],
  mail: [1240, 800],
  hub: [720, 680] // the Hub's settings window (its flyout is sized in hub.ts)
}
/** Apps that keep one window and open new files in it (the others open a new window per launch). */
const SINGLE_WINDOW = new Set<AppId>(['player', 'images', 'music', 'mail'])
/** Apps that show PDFs with Chromium's built-in viewer (Docura). */
const PDF_APPS = new Set<AppId>(['pdf'])

const isFolder = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

const launchFiles = new Map<number, string[]>()
/** Which Hub page a window shows. */
const views = new Map<number, WindowView>()
/** This app's own windows: Auralis can also have ones that belong to an extension. */
const own = new Set<BrowserWindow>()
let hubSettings: BrowserWindow | null = null
let hubShow: ((near: null) => void) | null = null
/** Windows whose page has unsaved work (see IPC.setCloseGuard). */
const guarded = new Set<number>()

/** The command that starts a Facet app (in development Electron also needs the project folder). */
function appCommand(id: AppId): { exe: string; args: string[] } {
  return { exe: process.execPath, args: [...(app.isPackaged ? [] : [app.getAppPath()]), `--app=${id}`] }
}

// Must happen before the app is ready: identity and data folder.
app.setName(info.name)
// Development only: FACET_DEV_APPDATA puts every Facet folder somewhere else (Electron asks Windows for AppData and
// ignores the APPDATA variable), so a test run never touches your own profile or its single-instance lock.
if (!app.isPackaged && process.env.FACET_DEV_APPDATA) app.setPath('appData', process.env.FACET_DEV_APPDATA)
app.setPath('userData', join(app.getPath('appData'), 'Facet', appId))
// Lets <video> stream local files through facet-media:// with seeking.
protocol.registerSchemesAsPrivileged([
  { scheme: 'facet-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])

if (!app.requestSingleInstanceLock({ app: appId })) {
  app.quit()
} else {
  app.setAppUserModelId(info.aumid)
  Menu.setApplicationMenu(null) // no default menu: faster startup, shortcuts are our own

  app.on('second-instance', (_event, argv, cwd) => {
    // The Hub again (Start menu, desktop): show its flyout.
    if (appId === 'hub') return hubShow?.(null)
    const again = parseArgs(argv, cwd)
    if (again.signIn && appId === 'browser') void signInFiles(again.signIn).then((files) => files.length && openApp(appId, files, true))
    else openApp(appId, again.files, true)
  })

  app.whenReady().then(async () => {
    loadSettings()
    migrateOldData()
    registerIpc()
    ;(await import('./recent')).setupRecent(appId)
    // Load only what this app needs.
    if (appId === 'browser') (await import('./browser')).setupBrowser()
    if (appId !== 'browser' && appId !== 'hub') (await import('./media')).setupMedia() // Devora uses it for images in Markdown previews
    if (appId !== 'browser' && appId !== 'hub') (await import('./fs')).setupFs()
    if (appId === 'editor') {
      ;(await import('./editor')).setupEditor()
      ;(await import('./git')).setupGit()
    }
    if (appId === 'music') (await import('./music')).setupMusic()
    if (appId === 'mail') (await import('./mail')).setupMail()
    ;(await import('./updates')).setupUpdates(appId)
    if (appId === 'hub') {
      const hub = await import('./hub')
      hub.setupHub({ load: loadUi, openSettings: openHubSettings }, process.argv.includes('--hidden'))
      hubShow = hub.showFlyout
      return
    }
    createWindow(args.signIn && appId === 'browser' ? await signInFiles(args.signIn) : args.files)
    if (appId === 'browser') (await import('./drm')).setupDrm()
  })

  // Settings are shared: changes made here or in another Facet app reach every window.
  onSettingsChange((next) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(IPC.settingsChanged, next)
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow([])
  })
  app.on('before-quit', () => {
    flushSettings()
    JsonFile.flushAll()
  })
}

/** The device page Netrix wants shown (its sign-in waits in browser/signIn.ts); nothing when Netrix doesn't answer. */
async function signInFiles(link: string): Promise<string[]> {
  const url = await (await import('./browser/signIn')).openSignInLink(link)
  return url ? [url] : []
}

/** Earlier versions kept browser history in the shared folder; copy it into the browser's own folder once. */
function migrateOldData(): void {
  if (appId !== 'browser') return
  const root = join(app.getPath('appData'), 'Facet')
  for (const name of ['history.json', 'bookmarks.json']) {
    const from = join(root, name)
    const to = join(app.getPath('userData'), name)
    try {
      if (existsSync(from) && !existsSync(to)) copyFileSync(from, to)
    } catch {
      /* not important */
    }
  }
}

function isDark(): boolean {
  const theme = getSettings().theme
  return theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
}

/** The Hub's settings: one window, brought to the front if it's open. */
function openHubSettings(): void {
  if (hubSettings && !hubSettings.isDestroyed()) {
    if (hubSettings.isMinimized()) hubSettings.restore()
    hubSettings.focus()
    return
  }
  hubSettings = createWindow([], 'settings')
}

/** Loads the UI into a window (the Hub tells it which page). */
function loadUi(win: BrowserWindow, view?: WindowView): void {
  const id = win.webContents.id
  own.add(win)
  win.once('closed', () => own.delete(win))
  if (view) views.set(id, view)
  win.on('closed', () => views.delete(id))
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

function createWindow(files: string[], view?: 'settings' | 'private'): BrowserWindow {
  const settings = getSettings()
  const dark = isDark()
  const saved = own.size === 0 ? settings.windowBounds[appId] : undefined
  const [w, h] = SIZES[appId]
  const bounds = saved && isOnScreen(saved) ? saved : { width: w, height: h }

  const win = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 320,
    show: false,
    title: info.name,
    icon: iconFile(appId, process.platform === 'win32' ? 'ico' : 'png'),
    backgroundColor: dark ? '#0d0d14' : '#f6f6fa', // matches the UI so there is no white flash
    titleBarStyle: 'hidden',
    titleBarOverlay:
      process.platform === 'darwin'
        ? undefined
        : { color: dark ? '#0d0d14' : '#f6f6fa', symbolColor: dark ? '#e8e8f0' : '#1c1c28', height: TITLE_BAR_HEIGHT },
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      plugins: PDF_APPS.has(appId), // Chromium's built-in PDF viewer
      webviewTag: appId === 'browser' // browser tabs are <webview>s; each one is locked down in will-attach-webview
    }
  })
  // A pinch on the touchpad would blow up the whole window; the apps zoom their own content.
  win.webContents.on('dom-ready', () => void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined))

  // Windows taskbar: group under this app, with its icon, and relaunch as this app when pinned.
  if (process.platform === 'win32') {
    const cmd = appCommand(appId)
    win.setAppDetails({
      appId: info.aumid,
      appIconPath: iconFile(appId, 'ico'),
      appIconIndex: 0,
      relaunchCommand: [cmd.exe, ...cmd.args].map((a) => `"${a}"`).join(' '),
      relaunchDisplayName: info.name
    })
  }

  const id = win.webContents.id
  launchFiles.set(id, files)
  win.on('closed', () => {
    launchFiles.delete(id)
    guarded.delete(id)
  })

  if (saved?.maximized) win.maximize()
  win.once('ready-to-show', () => win.show())

  win.on('close', (e) => {
    // Unsaved work: let the page ask the user; it closes the window again when done.
    if (guarded.has(id)) {
      e.preventDefault()
      if (win.isMinimized()) win.restore()
      win.focus()
      win.webContents.send(IPC.closeRequested)
      return
    }
    const b = win.getNormalBounds()
    updateSettings({ windowBounds: { ...getSettings().windowBounds, [appId]: { ...b, maximized: win.isMaximized() } } })
  })

  // The app UI never navigates away; links open in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (dev && url.startsWith(dev)) return
    event.preventDefault()
    // A link clicked in Docura's PDF viewer navigates the whole page: open it in Auralis instead.
    if (PDF_APPS.has(appId) && /^https?:\/\//i.test(url)) openApp('browser', [url])
  })
  // Keys typed inside a frame (Docura's PDF viewer) never reach the page's own shortcuts.
  // Hand "go back" keys to it, so Esc closes the viewer even after clicking into the PDF.
  if (PDF_APPS.has(appId)) {
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type !== 'keyDown') return
      if (input.key !== 'Escape' && !(input.alt && input.key === 'ArrowLeft')) return
      const focused = win.webContents.focusedFrame
      if (!focused || focused === win.webContents.mainFrame) return
      win.webContents.send('facet:forwarded-key', { key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt })
    })
  }
  // Frames inside the UI (Docura's PDF viewer) never leave their file: a web link in a PDF opens in Auralis instead.
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    const url = event.url
    if (/^facet-media:|^chrome-extension:|^about:blank/i.test(url)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) openApp('browser', [url])
  })

  loadUi(win, view)

  // On a first run, antivirus scanning can stall the very first page load; try once more if it hangs.
  const watchdog = setTimeout(() => {
    if (!win.isDestroyed() && win.webContents.isLoading()) win.webContents.reload()
  }, 20_000)
  win.webContents.once('did-finish-load', () => clearTimeout(watchdog))
  return win
}

function isOnScreen(b: { x: number; y: number; width: number; height: number }): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) => {
    const overlapX = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x)
    const overlapY = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y)
    return overlapX > 100 && overlapY > 50
  })
}

/**
 * Opens files or a window in a Facet app. For this app: single-window apps reuse their
 * window, the others open a new one. Other apps are started as their own process
 * (if one is already running, its single-instance lock hands it the request).
 */
export function openApp(id: AppId, files: string[] = [], relaunch = false): void {
  if (id === appId) {
    const focused = BrowserWindow.getFocusedWindow()
    const existing = focused && own.has(focused) ? focused : [...own][0]
    // Devora: a folder gets its own window (like VS Code); single files go to the open window.
    if (appId === 'editor' && files.some(isFolder)) {
      createWindow([files.find(isFolder)!])
      return
    }
    // Docura and Zyvera open each PDF or archive in a window of its own.
    if (existing && (SINGLE_WINDOW.has(appId) || (relaunch && files.length > 0 && !['pdf', 'archiver'].includes(appId)))) {
      if (existing.isMinimized()) existing.restore()
      existing.focus()
      if (files.length) existing.webContents.send(IPC.openFiles, files)
    } else createWindow(files)
    return
  }
  const cmd = appCommand(id)
  spawn(cmd.exe, [...cmd.args, ...files], { detached: true, stdio: 'ignore' }).unref()
}

function registerIpc(): void {
  ipcMain.handle(IPC.getLaunch, (e): LaunchInfo => ({
    app: appId,
    view: views.get(e.sender.id),
    files: launchFiles.get(e.sender.id) ?? [],
    platform: process.platform,
    version: app.getVersion()
  }))
  ipcMain.handle(IPC.getSettings, () => getSettings())
  ipcMain.handle(IPC.setSettings, (_e, patch: unknown) => updateSettings(patch))
  // Auralis: a private window (every tab private), optionally opening a link.
  ipcMain.on(IPC.openWindow, (_e, kind: unknown, url: unknown) => {
    const link = typeof url === 'string' && /^https?:\/\//i.test(url) && url.length < 4096 ? [url] : []
    createWindow(link, kind === 'private' && appId === 'browser' ? 'private' : undefined)
  })
  ipcMain.on(IPC.openApp, (_e, id: unknown, files: unknown) => {
    if (!isAppId(id)) return
    const list = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string' && f.length < 4096).slice(0, 500) : []
    openApp(id, list)
  })
  ipcMain.on(IPC.setTitleBar, (e, colors: { color: string; symbolColor: string }) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || process.platform === 'darwin') return
    if (typeof colors?.color !== 'string' || typeof colors?.symbolColor !== 'string') return
    // The Hub's flyout has no title bar (and its own background).
    if (views.get(e.sender.id) === 'flyout') return
    win.setBackgroundColor(colors.color)
    try {
      win.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbolColor, height: TITLE_BAR_HEIGHT })
    } catch {
      /* a window without the overlay */
    }
  })
  ipcMain.on(IPC.setCloseGuard, (e, on: unknown) => {
    if (on === true) guarded.add(e.sender.id)
    else guarded.delete(e.sender.id)
  })
  ipcMain.on(IPC.setFullScreen, (e, on: unknown) => {
    BrowserWindow.fromWebContents(e.sender)?.setFullScreen(on === true)
  })
  ipcMain.on(IPC.windowControl, (e, action: WindowControl) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    if (action === 'minimize') win.minimize()
    else if (action === 'toggle-maximize') (win.isMaximized() ? win.unmaximize() : win.maximize())
    else if (action === 'close') win.close()
    else if (action === 'toggle-devtools') win.webContents.toggleDevTools()
    else if (action === 'reload') win.webContents.reload()
  })
}
