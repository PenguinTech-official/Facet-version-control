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

/** Where each search engine gives suggestions as ["typed", ["suggestion", …]]. */
export const SUGGEST_URLS: Record<SearchEngineId, string> = {
  duckduckgo: 'https://duckduckgo.com/ac/?type=list&q=%s',
  brave: 'https://search.brave.com/api/suggest?q=%s',
  startpage: 'https://www.startpage.com/osuggestions?q=%s',
  google: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s',
  bing: 'https://api.bing.com/osjson.aspx?query=%s'
}

/**
 * Whether what's typed may go to the search engine for suggestions: only words. Addresses (also half-typed ones,
 * like 192.168), paths, e-mail addresses and anything long stay on this PC.
 */
export function maySuggest(text: string): boolean {
  const t = text.trim()
  if (t.length < 2 || t.length > 80) return false
  if (/[@\\/:]/.test(t)) return false
  if (/^\d{1,3}(\.\d{0,3}){1,3}\b/.test(t)) return false
  return /\s/.test(t) || !t.includes('.')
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

export interface ProxyTest {
  state: 'direct' | 'ok' | 'unreachable' | 'needsLogin' | 'badLogin' | 'wrongType' | 'refused' | 'blocked'
  /** The proxy, e.g. "SOCKS5 127.0.0.1:1080". */
  server: string
  ms?: number
}

/**
 * A proxy as people paste it: host, host:port, scheme://host:port, scheme://user:password@host:port or
 * host:port:user:password. null when it isn't one.
 */
export function parseProxy(text: string): { scheme?: 'http' | 'https' | 'socks5'; host: string; port?: number; user?: string; pass?: string } | null {
  // host:port:user:password, as proxy sellers list them (the password may contain "@").
  const list = /^([a-z0-9.-]{1,253}):(\d{1,5}):([^:\s]+):(\S+)$/i.exec(text.trim())
  if (list && !/@[^@:]+:\d+$/.test(text.trim()) && Number(list[2]) >= 1 && Number(list[2]) <= 65535)
    return { host: list[1], port: Number(list[2]), user: list[3], pass: list[4] }
  const m = /^(?:([a-z0-9]+):\/\/)?(?:([^:@\s/]+):([^@\s]*)@)?(\[[0-9a-f:]{2,45}\]|[a-z0-9.-]{1,253})(?::(\d{1,5}))?\/?$/i.exec(text.trim())
  if (!m) return null
  const kind = m[1]?.toLowerCase()
  const scheme = !kind ? undefined : kind === 'http' || kind === 'https' ? kind : kind === 'socks5' || kind === 'socks5h' || kind === 'socks' ? 'socks5' : null
  const port = m[5] ? Number(m[5]) : undefined
  if (scheme === null || (port !== undefined && (port < 1 || port > 65535))) return null
  const plain = (v: string): string => {
    try {
      return decodeURIComponent(v)
    } catch {
      return v
    }
  }
  return { scheme, host: m[4], port, user: m[2] && plain(m[2]), pass: m[2] && plain(m[3]) }
}

/** The host an address is on, for Internet Explorer mode; '' when it can't be shown there. */
export function ieHost(url: string): string {
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && /^[\w.-]{1,253}$/.test(u.hostname) ? u.hostname.toLowerCase() : ''
  } catch {
    return ''
  }
}

/** An address on your own network (or a plain name, which only your own network knows). */
export const isLocalHost = (host: string): boolean =>
  /^(10|127)\.\d+\.\d+\.\d+$|^192\.168\.\d+\.\d+$|^169\.254\.\d+\.\d+$|^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) || /^[\w-]+$/.test(host) || /\.(local|lan|home\.arpa)$/.test(host)

/** Where an IE view goes in its window, in real pixels. */
export interface IePlace {
  x: number
  y: number
  w: number
  h: number
  show: boolean
}
export type IeCommand = ({ cmd: 'place' } & IePlace) | { cmd: 'go'; url: string } | { cmd: 'back' | 'forward' | 'reload' | 'stop' | 'close' }
export type IeEvent =
  | { type: 'state'; url: string; back: boolean; forward: boolean; loading: boolean }
  | { type: 'title'; title: string }
  /** The page wanted to go to (or open) a site that isn't allowed in IE mode. */
  | { type: 'blocked'; url: string }
  | { type: 'newtab'; url: string }
  | { type: 'filled'; ok: boolean; name: string }
  | { type: 'ended' }

/** An installed Chrome extension, as Settings and the address bar show it. */
export interface ExtensionInfo {
  key: string
  /** Chrome's id; '' while it isn't running. */
  id: string
  name: string
  version: string
  enabled: boolean
  running: boolean
  /** It has a toolbar button. */
  button: boolean
  /** Its id in the Chrome Web Store, if it came from there. */
  store?: string
  /** A newer version waits: it wants more access than you agreed to. */
  asks?: boolean
  /** Its button is on the address bar; otherwise it's in the extensions menu. */
  pinned: boolean
  /** It decides how normal tabs connect (a VPN). */
  proxy?: boolean
  icon: string
  badge: string
}

/** The extension a Chrome Web Store page is about; '' on other pages. */
export const storeExtension = (url: string): string =>
  /^https:\/\/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore)\/detail\/(?:[^/?#]+\/)?([a-p]{32})(?:[/?#]|$)/.exec(url)?.[1] ?? ''

/** Bitwarden's place in the store: here it comes from Bitwarden's own releases. */
export const BITWARDEN_STORE_ID = 'nngceckbapebfimnlniiiahkandclblb'

export type PageTool = 'print' | 'pdf' | 'pip' | 'reader' | 'translate' | 'original' | 'screenshot'

/** How far a sideways swipe is: -1 (back) to 1 (forward), 0 when it is let go; `go` when it was far enough. */
export interface Swipe {
  webContentsId: number
  amount: number
  go?: 'back' | 'forward'
}

/** A Chrome or Edge profile bookmarks and history can come from. */
export interface ImportSource {
  id: string
  name: string
}
export interface ImportResult {
  bookmarks?: number
  pages?: number
  error?: string
}

/** Pages on your own network or PC never go to Google Translate. */
export function canTranslate(url: string): boolean {
  try {
    const u = new URL(url)
    return /^https?:$/.test(u.protocol) && !isLocalHost(u.hostname)
  } catch {
    return false
  }
}

/** Google's name for a language: the PC's "en-GB" is "en" there. */
export const translateLanguage = (language: string): string =>
  /^zh/i.test(language) ? (/tw|hk|hant/i.test(language) ? 'zh-TW' : 'zh-CN') : language.split('-')[0] || 'en'

export const BROWSER_IPC = {
  // renderer -> main
  addVisit: 'browser:add-visit',
  suggest: 'browser:suggest',
  /** Suggestions from the search engine. */
  searchSuggest: 'browser:search-suggest',
  topSites: 'browser:top-sites',
  ieOpen: 'browser:ie-open',
  ieCommand: 'browser:ie-command',
  ieEvent: 'browser:ie-event',
  /** main -> renderer: a sign-in from Netrix went into a page (or found no place). */
  signInNote: 'browser:sign-in-note',
  bookmarks: 'browser:bookmarks',
  toggleBookmark: 'browser:toggle-bookmark',
  favicon: 'browser:favicon',
  clearData: 'browser:clear-data',
  certProblem: 'browser:cert-problem',
  certAccept: 'browser:cert-accept',
  /** Tries the proxy for an address and says what's wrong. */
  proxyTest: 'browser:proxy-test',
  proxyLogin: 'browser:proxy-login',
  /** main -> renderer: the proxy answered this page's request with "sign in first" (407). */
  proxyRefused: 'browser:proxy-refused',
  setProxyLogin: 'browser:set-proxy-login',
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
  findInPage: 'browser:find-in-page',
  extensions: 'browser:extensions',
  extensionAdd: 'browser:extension-add',
  extensionEnable: 'browser:extension-enable',
  extensionRemove: 'browser:extension-remove',
  extensionPin: 'browser:extension-pin',
  extensionClick: 'browser:extension-click',
  /** The page this window shows now (null: the home page). */
  activePage: 'browser:active-page',
  pageTool: 'browser:page-tool',
  pageProblem: 'browser:page-problem',
  /** main -> renderer: a sideways swipe on the touchpad over a page. */
  swipe: 'browser:swipe',
  /** main -> renderer: Ctrl + wheel (dir) or two fingers on the touchpad (pinch: how far) over a page. */
  zoomStep: 'browser:zoom-step',
  importSources: 'browser:import-sources',
  importRun: 'browser:import-run',
  /** main -> renderer: an extension was added, removed, or changed its button. */
  extensionsChanged: 'browser:extensions-changed',
  /** main -> renderer: an extension closes a tab. */
  extensionTab: 'browser:extension-tab'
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

/** A site you can search in from the address bar. */
export interface SiteSearch {
  host: string
  name: string
  /** Its search address, with %s where the words go. */
  url: string
  /** Found on a page you visited: goes when you clear the history. */
  learned?: boolean
}

export const SITE_SEARCHES: SiteSearch[] = [
  { host: 'youtube.com', name: 'YouTube', url: 'https://www.youtube.com/results?search_query=%s' },
  { host: 'wikipedia.org', name: 'Wikipedia', url: 'https://en.wikipedia.org/w/index.php?search=%s' },
  { host: 'github.com', name: 'GitHub', url: 'https://github.com/search?q=%s' },
  { host: 'reddit.com', name: 'Reddit', url: 'https://www.reddit.com/search/?q=%s' },
  { host: 'amazon.com', name: 'Amazon', url: 'https://www.amazon.com/s?k=%s' },
  { host: 'amazon.in', name: 'Amazon India', url: 'https://www.amazon.in/s?k=%s' },
  { host: 'flipkart.com', name: 'Flipkart', url: 'https://www.flipkart.com/search?q=%s' },
  { host: 'ebay.com', name: 'eBay', url: 'https://www.ebay.com/sch/i.html?_nkw=%s' },
  { host: 'maps.google.com', name: 'Google Maps', url: 'https://www.google.com/maps/search/%s' },
  { host: 'stackoverflow.com', name: 'Stack Overflow', url: 'https://stackoverflow.com/search?q=%s' },
  { host: 'imdb.com', name: 'IMDb', url: 'https://www.imdb.com/find/?q=%s' },
  { host: 'x.com', name: 'X', url: 'https://x.com/search?q=%s' },
  { host: 'open.spotify.com', name: 'Spotify', url: 'https://open.spotify.com/search/%s' },
  { host: 'npmjs.com', name: 'npm', url: 'https://www.npmjs.com/search?q=%s' },
  { host: 'developer.mozilla.org', name: 'MDN', url: 'https://developer.mozilla.org/en-US/search?q=%s' }
]

/** The site of an address, without www. */
export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** A search address that is safe to use, or ''. */
export const cleanTemplate = (url: string): string => (url.length < 1000 && url.includes('%s') && /^https?:\/\/[^%/?#]+[/?]/i.test(url) && siteHost(url.replace('%s', 'x')) ? url : '')

/** The sites meant by what's typed: "you", "youtube.com" or "@you". Yours come before the built-in ones. */
export function findSites(typed: string, own: SiteSearch[]): SiteSearch[] {
  const at = typed.startsWith('@')
  const t = typed.toLowerCase().replace(/^@/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '')
  if (/\s/.test(typed) || (!at && t.length < 2)) return []
  const all = [...own, ...SITE_SEARCHES.filter((s) => !own.some((o) => o.host === s.host))]
  return all.filter((s) => s.host.startsWith(t) || s.name.toLowerCase().replace(/\s/g, '').startsWith(t) || s.host.split('.').slice(0, -1).some((p) => p.startsWith(t)))
}

/** Whether a page is made dark: all websites when it's on, except those you chose to leave as they are. */
export function darkFor(url: string, s: { forceDark: boolean; darkExcept: string[] }): boolean {
  return s.forceDark && /^https?:/i.test(url) && !s.darkExcept.includes(siteHost(url))
}

/** What was found out about a page that didn't open. */
export interface PageProblem {
  why?: string
  /** An address that does work. */
  better?: string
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
