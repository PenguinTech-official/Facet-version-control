import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeTheme, screen, Tray, type Rectangle } from 'electron'
import { join } from 'node:path'
import { HUB_IPC, type HubStatus } from '@shared/recent'
import { APPS } from '@shared/types'
import { iconFile } from './icons'
import { getSettings, onSettingsChange } from './settings'
import { quietCheck } from './updates'

/**
 * The Hub (Facet): a launcher that lives in the tray. Its flyout opens from the tray icon or Win+Alt+F, shows the
 * apps and the recent list, and hides again when you click elsewhere. Settings open in a normal window.
 */

const WIDTH = 400
const HEIGHT = 480
/** Tried in order: Windows (or another program) may already own one. */
const SHORTCUTS: [accelerator: string, label: string][] = [
  ['Super+Alt+F', 'Win+Alt+F'],
  ['Super+Alt+Space', 'Win+Alt+Space'],
  ['Control+Alt+Space', 'Ctrl+Alt+Space']
]

interface HubDeps {
  /** Loads the UI into a window, as the given Hub page. */
  load(win: BrowserWindow, view: 'flyout'): void
  openSettings(): void
}

let flyout: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let hiddenAt = 0
let shortcutError: string | null = null
/** The shortcut in use, if any. */
let shortcut: [string, string] | null = null
const shortcutLabel = (): string => (shortcut ?? SHORTCUTS[0])[1]

const dark = (): boolean => {
  const t = getSettings().theme
  return t === 'dark' || (t === 'system' && nativeTheme.shouldUseDarkColors)
}

function hide(): void {
  if (!flyout || !flyout.isVisible()) return
  hiddenAt = Date.now()
  flyout.hide()
}

/** Next to the tray icon, or (shortcut, Start menu) in the middle of the screen the mouse is on. */
function place(near: Rectangle | null): void {
  if (!flyout) return
  const display = near ? screen.getDisplayMatching(near) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  let x: number
  let y: number
  if (near && near.width > 0) {
    x = Math.round(near.x + near.width / 2 - WIDTH / 2)
    x = Math.min(Math.max(x, wa.x + 8), wa.x + wa.width - WIDTH - 8)
    y = near.y > wa.y + wa.height / 2 ? wa.y + wa.height - HEIGHT - 8 : wa.y + 8
  } else {
    x = Math.round(wa.x + (wa.width - WIDTH) / 2)
    y = Math.round(wa.y + wa.height * 0.2)
  }
  flyout.setBounds({ x, y, width: WIDTH, height: HEIGHT })
}

export function showFlyout(near: Rectangle | null = null): void {
  if (!flyout) return
  place(near)
  flyout.setBackgroundColor(dark() ? '#14141d' : '#ffffff')
  flyout.show()
  flyout.focus()
  flyout.webContents.send(HUB_IPC.shown)
  quietCheck()
}

function toggle(near: Rectangle | null): void {
  if (!flyout) return
  if (flyout.isVisible()) return hide()
  // The click on the tray icon took the focus away first, which hid it: that click meant "close".
  if (Date.now() - hiddenAt < 300) return
  showFlyout(near)
}

function applyShortcut(): void {
  if (shortcut) globalShortcut.unregister(shortcut[0])
  shortcut = null
  shortcutError = null
  if (!getSettings().hubShortcut) return
  for (const pair of SHORTCUTS) {
    try {
      if (globalShortcut.register(pair[0], () => toggle(null))) {
        shortcut = pair
        return
      }
    } catch {
      /* try the next one */
    }
  }
  shortcutError = `${SHORTCUTS.map((p) => p[1]).join(' and ')} are all taken by other programs.`
}

/** Start with Windows: in the tray, without showing the flyout. Only the installed app registers itself. */
function applyLogin(): void {
  if (!app.isPackaged || process.platform !== 'win32') return
  // Named by the Hub's app id, which the uninstaller removes (see scripts/make-installer-nsh.mjs).
  app.setLoginItemSettings({ openAtLogin: getSettings().hubAtLogin, name: APPS.hub.aumid, path: process.execPath, args: ['--app=hub', '--hidden'] })
}

export function setupHub(deps: HubDeps, startHidden: boolean): void {
  flyout = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'Facet',
    icon: iconFile('hub', 'ico'),
    backgroundColor: dark() ? '#14141d' : '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  flyout.on('blur', hide)
  flyout.on('close', (e) => {
    if (quitting) return
    e.preventDefault() // Alt+F4 hides it; Quit is in the tray menu
    hide()
  })
  flyout.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  flyout.webContents.on('will-navigate', (e, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (!(dev && url.startsWith(dev))) e.preventDefault()
  })
  deps.load(flyout, 'flyout')

  applyShortcut()
  tray = new Tray(iconFile('hub', 'ico'))
  tray.setToolTip(shortcut ? `Facet (${shortcutLabel()})` : 'Facet')
  tray.on('click', (_e, bounds) => toggle(bounds))
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Facet', click: () => showFlyout(tray?.getBounds() ?? null) },
      { label: 'Settings', click: () => deps.openSettings() },
      { type: 'separator' },
      { label: 'Quit Facet', click: () => quit() }
    ])
  )

  ipcMain.on(HUB_IPC.hide, hide)
  ipcMain.on(HUB_IPC.openSettings, () => {
    hide()
    deps.openSettings()
  })
  ipcMain.on(HUB_IPC.quit, () => quit())
  ipcMain.handle(HUB_IPC.status, (): HubStatus => ({
    shortcutLabel: shortcutLabel(),
    shortcutError: getSettings().hubShortcut ? shortcutError : null,
    installed: app.isPackaged
  }))

  applyLogin()
  onSettingsChange((next, prev) => {
    if (next.hubShortcut !== prev.hubShortcut) {
      applyShortcut()
      tray?.setToolTip(shortcut ? `Facet (${shortcutLabel()})` : 'Facet')
    }
    if (next.hubAtLogin !== prev.hubAtLogin) applyLogin()
  })
  app.on('will-quit', () => globalShortcut.unregisterAll())

  if (!startHidden) flyout.once('ready-to-show', () => showFlyout(null))
}

function quit(): void {
  quitting = true
  app.quit()
}

/** Quitting from elsewhere (an update) must close the flyout too. */
app.on('before-quit', () => {
  quitting = true
})
