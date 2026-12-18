import type { SearchEngineId } from './browser'

/** Facet is a family of separate apps that share one install. */
export type AppId = 'browser' | 'player' | 'editor' | 'files' | 'archiver' | 'images' | 'pdf' | 'music' | 'mail' | 'hub'
/** @deprecated old name, same thing */
export type ModuleId = AppId

export const APP_IDS: readonly AppId[] = ['browser', 'player', 'files', 'editor', 'music', 'mail', 'images', 'pdf', 'archiver', 'hub']
/** The nine apps, without the Hub (Facet's launcher). */
export const SUITE_APPS: readonly AppId[] = APP_IDS.filter((id) => id !== 'hub')
export const MODULE_IDS = APP_IDS

/** The app names also work as ids on the command line: --app=veyra is --app=player. */
export const APP_ALIASES: Record<string, AppId> = { auralis: 'browser', veyra: 'player', vexa: 'files', devora: 'editor', zyvera: 'archiver', lumora: 'images', docura: 'pdf', sonora: 'music', elaris: 'mail', facet: 'hub' }

/** Turns an id or an app name ("Veyra", "player") into an app id. */
export function toAppId(value: unknown): AppId | null {
  if (typeof value !== 'string') return null
  const v = value.toLowerCase()
  return isAppId(v) ? v : (APP_ALIASES[v] ?? null)
}

export function isAppId(value: unknown): value is AppId {
  return typeof value === 'string' && (APP_IDS as readonly string[]).includes(value)
}
export const isModuleId = isAppId

export interface AppInfo {
  id: AppId
  /** The name on the Start menu, the desktop and the window: "Veyra" (until 0.2: "Facet Veyra"). */
  name: string
  /** The name alone: "Veyra". */
  short: string
  /** What it is, for people who don't know the name yet: "Video player". */
  kind: string
  /** Windows taskbar identity; the installer's shortcuts use the same id. */
  aumid: string
  tagline: string
  color: string
}

export const APPS: Record<AppId, AppInfo> = {
  browser: { id: 'browser', name: 'Auralis', short: 'Auralis', kind: 'Browser', aumid: 'app.facet.browser', tagline: 'Private browsing with a built-in adblocker', color: '#8B7BFF' },
  player: { id: 'player', name: 'Veyra', short: 'Veyra', kind: 'Video player', aumid: 'app.facet.player', tagline: 'Video and audio in almost any format', color: '#22D3EE' },
  files: { id: 'files', name: 'Vexa', short: 'Vexa', kind: 'File manager', aumid: 'app.facet.files', tagline: 'Browse, preview and manage your files', color: '#F59E0B' },
  editor: { id: 'editor', name: 'Devora', short: 'Devora', kind: 'Code editor', aumid: 'app.facet.editor', tagline: 'Code editor with a terminal and Markdown preview', color: '#0EA5E9' },
  images: { id: 'images', name: 'Lumora', short: 'Lumora', kind: 'Image viewer', aumid: 'app.facet.images', tagline: 'Photos and images, with zoom and slideshow', color: '#10B981' },
  pdf: { id: 'pdf', name: 'Docura', short: 'Docura', kind: 'PDF viewer', aumid: 'app.facet.pdf', tagline: 'Read, search and print PDFs', color: '#F43F5E' },
  archiver: { id: 'archiver', name: 'Zyvera', short: 'Zyvera', kind: 'Archive manager', aumid: 'app.facet.archiver', tagline: 'ZIP, 7z, RAR and more: open, extract and create', color: '#EC4899' },
  music: { id: 'music', name: 'Sonora', short: 'Sonora', kind: 'Music player', aumid: 'app.facet.music', tagline: 'Your music library, playlists and a mini player', color: '#F97316' },
  mail: { id: 'mail', name: 'Elaris', short: 'Elaris', kind: 'Email', aumid: 'app.facet.mail', tagline: 'Email for Outlook, Gmail and your own mail server', color: '#6366F1' },
  hub: { id: 'hub', name: 'Facet', short: 'Facet', kind: 'Launcher', aumid: 'app.facet.hub', tagline: 'Open your apps and recent files from one place', color: '#7C6BFF' }
}

export type ThemePref = 'dark' | 'light' | 'system'

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

/** One settings file shared by every Facet app (theme, accent), plus each app's own options. */
export interface Settings {
  theme: ThemePref
  /** Accent color as a hex string. */
  accent: string
  /** Turns off animations. */
  reduceMotion: boolean
  /** Remembered window size and position, per app. */
  windowBounds: Partial<Record<AppId, WindowBounds>>

  // ----- Browser -----
  searchEngine: SearchEngineId
  adblock: boolean
  /** Sites (host names) where the adblocker is turned off. */
  adblockAllow: string[]
  stripTracking: boolean
  gpc: boolean
  secureDns: boolean
  /** Unloads background browser tabs after this many minutes (0 = never). */
  sleepTabsMin: number
  /** Open the tabs from last time when Auralis starts. */
  browserRestore: boolean
  /** The tab rail shows icons only. */
  browserRailCollapsed: boolean
  /** Private tabs go through Tor (the bundled tor.exe). */
  privateTor: boolean
  /** Proxy: Windows' setting, none, or the one below. */
  proxyMode: 'system' | 'direct' | 'manual'
  proxyScheme: 'http' | 'https' | 'socks5'
  proxyHost: string
  proxyPort: number
  /** Every site uses the proxy except proxySites, or only proxySites do. */
  proxyDefault: 'proxy' | 'direct'
  /** Site patterns: example.com (and its subdomains), *.example.com, or *. */
  proxySites: string[]

  // ----- Player -----
  /** Continue videos where you left off. */
  playerResume: boolean
  playerVolume: number
  /** Show subtitles automatically when a file has them. */
  playerAutoSubtitles: boolean

  // ----- Files -----
  filesShowHidden: boolean
  filesView: 'list' | 'grid' | 'gallery'

  // ----- Editor -----
  editorFontSize: number
  editorTabSize: number
  editorWordWrap: boolean
  editorMinimap: boolean
  /** Saves a second after you stop typing. */
  editorAutoSave: boolean
  /** Shell for the terminal; empty picks PowerShell 7, then Windows PowerShell. */
  editorShell: string

  // ----- Hub -----
  /** The apps note what you open (folders, files, projects) for the Hub's recent list. */
  recentItems: boolean
  /** Win+Alt+F opens the Hub. */
  hubShortcut: boolean
  /** The Hub starts with Windows (in the tray). */
  hubAtLogin: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  accent: '#7C6BFF',
  reduceMotion: false,
  windowBounds: {},
  searchEngine: 'duckduckgo',
  adblock: true,
  adblockAllow: [],
  stripTracking: true,
  gpc: true,
  secureDns: true,
  sleepTabsMin: 15,
  browserRestore: true,
  browserRailCollapsed: false,
  privateTor: false,
  proxyMode: 'system',
  proxyScheme: 'socks5',
  proxyHost: '127.0.0.1',
  proxyPort: 1080,
  proxyDefault: 'proxy',
  proxySites: [],
  playerResume: true,
  playerVolume: 1,
  playerAutoSubtitles: true,
  filesShowHidden: false,
  filesView: 'list',
  editorFontSize: 14,
  editorTabSize: 2,
  editorWordWrap: false,
  editorMinimap: true,
  editorAutoSave: false,
  recentItems: true,
  hubShortcut: true,
  hubAtLogin: false,
  editorShell: ''
}

/** The Hub's two pages; an Auralis window where every tab is private. */
export type WindowView = 'flyout' | 'settings' | 'private'

/** What this window is: which app, and any files it was asked to open. */
export interface LaunchInfo {
  app: AppId
  /** The Hub's flyout or settings window, or an Auralis private window. */
  view?: WindowView
  files: string[]
  platform: NodeJS.Platform
  version: string
}

export const IPC = {
  getLaunch: 'facet:get-launch',
  getSettings: 'facet:get-settings',
  setSettings: 'facet:set-settings',
  settingsChanged: 'facet:settings-changed',
  openWindow: 'facet:open-window',
  openApp: 'facet:open-app',
  openFiles: 'facet:open-files',
  setTitleBar: 'facet:set-title-bar',
  windowControl: 'facet:window-control',
  setFullScreen: 'facet:set-full-screen',
  /** The window has unsaved work: closing it asks the page first. */
  setCloseGuard: 'facet:set-close-guard',
  closeRequested: 'facet:close-requested'
} as const

export type WindowControl = 'minimize' | 'toggle-maximize' | 'close' | 'toggle-devtools' | 'reload'
