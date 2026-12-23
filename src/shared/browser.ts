/** Types and channels used by the Browser module on both sides of IPC. */

export const PARTITION = {
  normal: 'persist:browser',
  /** No `persist:` prefix: Electron keeps this session in memory only. */
  private: 'facet-private',
  /** Windows set to their own connection. Each road is its own session (Electron routes per session). */
  direct: 'persist:browser-direct',
  proxy: 'persist:browser-proxy',
  /** In memory, like private: nothing a Tor window does is kept. */
  tor: 'facet-tor'
} as const

/** Which session a page uses. */
export type Route = keyof typeof PARTITION

/** How a normal window reaches the web. "default" follows Settings (Windows' proxy, or the one set there). */
export type Connection = 'default' | 'direct' | 'proxy' | 'tor'

/** Private tabs keep their session (Tor when Settings say so); a normal tab follows its window's connection. */
export const routeOf = (isPrivate: boolean, c: Connection): Route => (isPrivate ? 'private' : c === 'default' ? 'normal' : c)

export const isRoute = (v: unknown): v is Route => typeof v === 'string' && Object.prototype.hasOwnProperty.call(PARTITION, v)

export type SearchEngineId = 'duckduckgo' | 'google' | 'bing' | 'brave' | 'startpage'

export const SEARCH_ENGINES: Record<SearchEngineId, { name: string; url: string }> = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' }
}

export function isSearchEngineId(v: unknown): v is SearchEngineId {
  return typeof v === 'string' && v in SEARCH_ENGINES
}

/** The bundled Tor that private tabs can use. */
export interface TorStatus {
  state: 'off' | 'starting' | 'ready' | 'error'
  /** Bootstrap progress, 0-100. */
  progress: number
  message?: string
}

export interface HistoryEntry {
  url: string
  title: string
  favicon?: string
  visits: number
  lastVisit: number
}

export interface Bookmark {
  url: string
  title: string
  favicon?: string
  added: number
}

export interface Suggestion {
  url: string
  title: string
  favicon?: string
  kind: 'bookmark' | 'history'
}

/** A tab in the saved session (private tabs are never saved). */
export interface SavedTab {
  url: string
  title: string
  favicon?: string
  pinned?: boolean
  muted?: boolean
  groupId?: string
}

export interface SavedSession {
  tabs: SavedTab[]
  groups: { id: string; name: string; color: string; collapsed?: boolean }[]
  active: number
}

export type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted' | 'paused'

export interface DownloadItem {
  id: string
  filename: string
  path: string
  url: string
  received: number
  total: number
  state: DownloadState
  started: number
  private: boolean
}

export interface PermissionRequest {
  id: number
  webContentsId: number
  origin: string
  permission: string
}

export interface OpenTabRequest {
  url: string
  private: boolean
  background: boolean
}

export const BROWSER_IPC = {
  // renderer -> main
  addVisit: 'browser:add-visit',
  suggest: 'browser:suggest',
  topSites: 'browser:top-sites',
  bookmarks: 'browser:bookmarks',
  toggleBookmark: 'browser:toggle-bookmark',
  favicon: 'browser:favicon',
  clearData: 'browser:clear-data',
  certProblem: 'browser:cert-problem',
  certAccept: 'browser:cert-accept',
  certAccepted: 'browser:cert-accepted',
  downloads: 'browser:downloads',
  downloadAction: 'browser:download-action',
  answerPermission: 'browser:answer-permission',
  adblockStatus: 'browser:adblock-status',
  history: 'browser:history',
  historyRemove: 'browser:history-remove',
  historyClear: 'browser:history-clear',
  /** The saved session, handed out once per start (to the first window). */
  sessionTake: 'browser:session-take',
  sessionSave: 'browser:session-save',
  /** How a web address would be reached with the current proxy setting (e.g. "SOCKS5 127.0.0.1:9050" or "DIRECT"). */
  proxyCheck: 'browser:proxy-check',
  torStatus: 'browser:tor-status',
  torChanged: 'browser:tor-changed',
  torNewCircuits: 'browser:tor-new-circuits',
  /** A window chose Tor: start it (if it isn't running) for the Tor session. */
  useTor: 'browser:use-tor',
  /** How a private tab would reach a web address (private tabs may use Tor). */
  proxyCheckPrivate: 'browser:proxy-check-private',
  // main -> renderer
  bookmarksChanged: 'browser:bookmarks-changed',
  downloadUpdated: 'browser:download-updated',
  openTab: 'browser:open-tab',
  blockedCount: 'browser:blocked-count',
  permissionRequest: 'browser:permission-request',
  findInPage: 'browser:find-in-page'
} as const

/** A certificate Auralis refused for a page (for its warning page). */
export interface CertProblem {
  host: string
  /** Chromium's reason, e.g. net::ERR_CERT_AUTHORITY_INVALID. */
  error: string
  /** SHA-256 fingerprint, as Electron gives it ("sha256/…"). */
  fingerprint: string
  subject: string
  issuer: string
  validFrom: number
  validTo: number
  selfSigned: boolean
}

export type DownloadAction = 'cancel' | 'pause' | 'resume' | 'open' | 'show' | 'remove'

/** Turns what the user typed into a URL: an address if it looks like one, otherwise a search. */
export function toUrl(input: string, engine: SearchEngineId): string {
  const text = input.trim()
  if (!text) return ''
  if (/^(https?|file|about|data|view-source):/i.test(text)) return text
  const looksLikeHost =
    !/\s/.test(text) &&
    (/^localhost(:\d+)?(\/|$)/i.test(text) ||
      /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text) ||
      /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?(\/|$|\?|#)/i.test(text))
  if (looksLikeHost) {
    const local = /^(localhost|127\.|\d{1,3}(\.\d{1,3}){3})/.test(text)
    return (local ? 'http://' : 'https://') + text
  }
  return SEARCH_ENGINES[engine].url.replace('%s', encodeURIComponent(text))
}

/** Query parameters that only exist to track people across sites. */
export const TRACKING_PARAMS = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^dclid$/i,
  /^gbraid$/i,
  /^wbraid$/i,
  /^msclkid$/i,
  /^mc_eid$/i,
  /^igshid$/i,
  /^yclid$/i,
  /^_hsenc$/i,
  /^_hsmi$/i,
  /^mkt_tok$/i,
  /^oly_(anon|enc)_id$/i,
  /^vero_id$/i,
  /^twclid$/i,
  /^ttclid$/i
]

/** Returns the URL without tracking parameters, or null if there were none. */
export function stripTracking(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!parsed.search) return null
  let changed = false
  for (const key of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.some((re) => re.test(key))) {
      parsed.searchParams.delete(key)
      changed = true
    }
  }
  return changed ? parsed.toString() : null
}
