import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  MenuItem,
  session,
  webContents,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents
} from 'electron'
import { clearCertExceptions, setupCertificates } from './certs'
import { BROWSER_IPC, PARTITION, isRoute, type Route, type DownloadAction, type OpenTabRequest, type PermissionRequest, SEARCH_ENGINES, SUGGEST_URLS, maySuggest } from '@shared/browser'
import { getSettings, onSettingsChange, updateSettings } from '../settings'
import { attachSession, forgetCount, resetCount, setAdblockEnabled, adblockReady } from './adblock'
import { attachDownloads, downloadAction, listDownloads } from './downloads'
import { addVisit, clearHistory, listBookmarks, listHistory, loadLibrary, removeHistory, suggest, toggleBookmark, topSites } from './library'
import { saveSession, takeSession } from './session'
import { applyProxy, proxyChanged, proxyLine } from './proxy'
import { answerFor, loginFor, saveLogin, showRoute, throughRelay, tryProxy } from './proxyLogin'
import { extensionKey, extensionLogin, extensionMenu, extensionProxy, extensionsReady, isExtensionPage, restartExtensions, setupExtensions } from './extensions'
import { setupIe } from './ie'
import { setupImport } from './importData'
import { applyDark, setupDark } from './darkMode'
import { pageProblem } from './pageProblem'
import { setupPageTools } from './pageTools'
import { learnSiteSearch } from './siteSearch'
import { setupSignIn } from './signIn'
import { restartTor, startTor, stopTor, torStatus } from './tor'
import type { Settings } from '@shared/types'

let normal: Session
let incognito: Session
/** Windows set to their own connection: straight out, through the proxy, through Tor. */
let direct: Session
let viaProxy: Session
let viaTor: Session

const sessionFor = (r: Route): Session => ({ normal, private: incognito, direct, proxy: viaProxy, tor: viaTor })[r]
const isBrowserSession = (ses: Session): boolean => [normal, incognito, direct, viaProxy, viaTor].includes(ses)
/** Sessions that keep nothing: private tabs and Tor windows. */
const isEphemeral = (ses: Session): boolean => ses === incognito || ses === viaTor
/** Windows set to Tor, by their UI's id: they need Tor before their first page exists. */
const torWindows = new Set<number>()
/** Somewhere a Tor window is open: Tor must keep running even with "Tor for private tabs" off. */
const torWindowsOpen = (): boolean => torWindows.size > 0 || webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.session === viaTor)

/** Shortcuts that must work even while a web page has keyboard focus. */
function isAppShortcut(input: Electron.Input): boolean {
  const ctrl = input.control || input.meta
  const k = input.key.toLowerCase()
  if (input.type !== 'keyDown') return false
  if (k === 'f5' || k === 'f12' || k === 'f6') return true
  if (input.alt && !ctrl && (k === 'arrowleft' || k === 'arrowright' || k === 'home')) return true
  if (!ctrl) return false
  // History (Ctrl+H), bookmarks (Ctrl+Shift+O), tab names (Ctrl+Shift+B), screenshot (Ctrl+Shift+S); Ctrl+B alone stays the page's (bold).
  if (input.shift && (k === 'o' || k === 'b' || k === 's')) return true
  return ['t', 'w', 'k', 'tab', 'l', 'f', 'r', 'd', 'n', 'h', ',', '=', '+', '-', '0', 'p', 'i', 'j'].includes(k) || /^[1-9]$/.test(k)
}

/**
 * Removes "Electron/x" and the app's own name ("Auralis/0.2.2", earlier "Facet Auralis/0.2.2") so sites see a normal
 * Chrome browser: some refuse to work otherwise (WhatsApp Web shows "works with Google Chrome 100+").
 */
function cleanUserAgent(ua: string): string {
  return ua.replace(/\s?Electron\/\S+/i, '').replace(/\(KHTML, like Gecko\).*?(?=Chrome\/)/, '(KHTML, like Gecko) ')
}

// ---------- permissions ----------

const ALWAYS_ALLOW = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock'])
const ASK = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'clipboard-read', 'idle-detection'])
const decisions = new WeakMap<Session, Map<string, boolean>>() // per session: "origin|permission" -> allowed
const pending = new Map<number, (allowed: boolean) => void>()
let permissionCounter = 0

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

function setupPermissions(ses: Session): void {
  decisions.set(ses, new Map())

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALWAYS_ALLOW.has(permission)) return callback(true)
    if (!ASK.has(permission)) return callback(false)
    const origin = originOf(details.requestingUrl || wc.getURL())
    const key = `${origin}|${permission}`
    const remembered = decisions.get(ses)!.get(key)
    if (remembered !== undefined) return callback(remembered)

    const host = wc.hostWebContents
    if (!host || host.isDestroyed()) return callback(false)
    const id = ++permissionCounter
    let label: string = permission
    if (permission === 'media') {
      const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? []
      label = types.includes('video') && types.includes('audio') ? 'camera and microphone' : types.includes('video') ? 'camera' : 'microphone'
    }
    pending.set(id, (allowed) => {
      decisions.get(ses)!.set(key, allowed)
      callback(allowed)
    })
    const req: PermissionRequest = { id, webContentsId: wc.id, origin, permission: label }
    host.send(BROWSER_IPC.permissionRequest, req)
    // If the page goes away before the user answers, deny.
    wc.once('destroyed', () => pending.get(id) && (pending.delete(id), callback(false)))
  })

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (ALWAYS_ALLOW.has(permission)) return true
    return decisions.get(ses)!.get(`${originOf(requestingOrigin)}|${permission}`) === true
  })
}

// ---------- sessions ----------

function setupSession(ses: Session, isPrivate: boolean): void {
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()))
  setupPermissions(ses)
  attachSession(ses)
  ses.registerPreloadScript({ type: 'frame', filePath: join(app.getAppPath(), 'out/preload/gestures.js') })
  attachDownloads(ses, isPrivate)

  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const headers = details.requestHeaders
    if (getSettings().gpc) {
      headers['Sec-GPC'] = '1'
      headers['DNT'] = '1'
    }
    callback({ requestHeaders: headers })
  })
}

let networkQueue = Promise.resolve()

/** Until Tor is up, Tor's session points at a closed port: pages fail rather than go out directly. */
const NOWHERE = { mode: 'fixed_servers' as const, proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' }

/**
 * Routes for every session. Private tabs use only Tor when Settings say so (never the manual proxy or a direct
 * route); windows set to a connection use theirs whatever Settings say.
 */
function applyNetwork(s: Settings): Promise<void> {
  networkQueue = networkQueue
    .then(async () => {
      const tor = s.privateTor || torWindowsOpen()
      if (tor) await useTor(await startTor()) // first, so Tor's pages never take another road meanwhile
      else stopTor()
      const known = proxyLine(s)
      const line = known && (await throughRelay(known, s))
      const theirs = extensionProxy()
      if (theirs) {
        await normal.setProxy(theirs)
        await normal.closeAllConnections()
      }
      await applyProxy([...(theirs ? [] : [normal]), ...(s.privateTor ? [] : [incognito])], s, line)
      await direct.setProxy({ mode: 'direct' })
      // "Through the proxy": the proxy from Settings for every site, whatever its per-site rules say.
      await viaProxy.setProxy(line ? { mode: 'fixed_servers', proxyRules: `${line.startsWith('SOCKS5') ? 'socks5' : line.startsWith('HTTPS') ? 'https' : 'http'}://${line.split(' ')[1]}`, proxyBypassRules: '<local>' } : NOWHERE)
      await Promise.all([direct, viaProxy].map((x) => x.closeAllConnections()))
      for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && isBrowserSession(wc.session)) wc.setWebRTCIPHandlingPolicy(webRtcPolicy(wc))
    })
    .catch((e) => console.error('[network]', e))
  return networkQueue
}

async function useTor(port: number): Promise<void> {
  const rules = { mode: 'fixed_servers' as const, proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' }
  const targets = getSettings().privateTor ? [incognito, viaTor] : [viaTor]
  for (const ses of targets) {
    await ses.setProxy(rules)
    await ses.closeAllConnections()
  }
}

/** WebRTC never leaks local addresses; through Tor or a proxy it may only use the proxy (no direct UDP). */
const webRtcPolicy = (wc: WebContents) =>
  (wc.session === incognito && getSettings().privateTor) || wc.session === viaTor || wc.session === viaProxy || (wc.session === normal && !!extensionProxy()) ? 'disable_non_proxied_udp' : 'default_public_interface_only'

/**
 * Signs in to the proxy from Settings when it asks. Chromium asks again after a wrong password: the second time for
 * the same page it isn't answered, so the page fails and says why instead of trying forever.
 */
function setupProxyLogin(): void {
  const asked = new Map<string, number>()
  app.on('login', (event, wc, details, auth, callback) => {
    if (!auth.isProxy || (wc && !isBrowserSession(wc.session))) return
    const ask = !wc || wc.session === normal ? extensionLogin(auth.host, auth.port, auth.realm, details.url) : null
    const login = ask ? null : answerFor(auth.host, auth.port, getSettings())
    if (!ask && !login) return
    const key = `${wc?.id} ${details.url}`
    const now = Date.now()
    for (const [k, t] of asked) if (now - t > 5000) asked.delete(k)
    if (asked.has(key)) return
    asked.set(key, now)
    event.preventDefault()
    if (login) callback(login.user, login.pass)
    else void ask!.then((v) => (v ? callback(v.user, v.pass) : callback()))
  })
}

function applySecureDns(on: boolean): void {
  app.configureHostResolver({
    secureDnsMode: on ? 'automatic' : 'off',
    secureDnsServers: on ? ['https://cloudflare-dns.com/dns-query', 'https://dns.quad9.net/dns-query'] : []
  })
}

// ---------- pages ----------

/** Pop-up windows, and the Auralis window whose tab opened them: their links open there. */
const popupHosts = new Map<number, WebContents>()

function sendOpenTab(from: WebContents, req: OpenTabRequest): void {
  const host = from.hostWebContents ?? popupHosts.get(from.id)
  if (host && !host.isDestroyed()) host.send(BROWSER_IPC.openTab, req)
}

function contextMenu(wc: WebContents, p: Electron.ContextMenuParams): void {
  const isPrivate = wc.session === incognito
  // From a Tor or proxy window, a private window would take another road (straight out, unless private tabs use Tor).
  const noPrivate = isPrivate || wc.session === viaTor || wc.session === viaProxy
  const items: MenuItemConstructorOptions[] = []
  const open = (url: string, priv: boolean): void => sendOpenTab(wc, { url, private: priv, background: false })

  if (p.linkURL) {
    items.push(
      { label: 'Open link in new tab', click: () => sendOpenTab(wc, { url: p.linkURL, private: isPrivate, background: true }) },
      ...(noPrivate ? [] : [{ label: 'Open link in private window', click: () => open(p.linkURL, true) }]),
      { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
      { type: 'separator' }
    )
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      { label: 'Open image in new tab', click: () => sendOpenTab(wc, { url: p.srcURL, private: isPrivate, background: true }) },
      { label: 'Save image', click: () => wc.downloadURL(p.srcURL) },
      { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
      { type: 'separator' }
    )
  }
  if (p.isEditable) {
    items.push(
      { label: 'Undo', role: 'undo', enabled: p.editFlags.canUndo },
      { label: 'Redo', role: 'redo', enabled: p.editFlags.canRedo },
      { type: 'separator' },
      { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
      { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste },
      { label: 'Select all', role: 'selectAll' },
      { type: 'separator' }
    )
  } else if (p.selectionText.trim()) {
    const text = p.selectionText.trim()
    const engine = SEARCH_ENGINES[getSettings().searchEngine]
    items.push(
      { label: 'Copy', role: 'copy' },
      {
        label: `Search ${engine.name} for "${text.length > 24 ? text.slice(0, 24) + '…' : text}"`,
        click: () => sendOpenTab(wc, { url: engine.url.replace('%s', encodeURIComponent(text)), private: isPrivate, background: false })
      },
      { type: 'separator' }
    )
  }
  if (!p.linkURL && !p.isEditable && p.mediaType !== 'image' && !p.selectionText.trim()) {
    items.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
      { type: 'separator' }
    )
  }
  const menu = Menu.buildFromTemplate(items)
  const more = extensionMenu(wc, p)
  for (const m of more) menu.append(m)
  if (more.length) menu.append(new MenuItem({ type: 'separator' }))
  menu.append(new MenuItem({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) }))
  menu.popup()
}

/**
 * A pop-up has no address bar, so its title bar starts with the site it's really on: a fake sign-in window can't pass
 * for the real one. A long name keeps its end, which is the part that says whose site it is.
 */
function showAddress(win: BrowserWindow): void {
  const page = win.webContents
  const update = (): void => {
    if (win.isDestroyed()) return
    let site = 'about:blank'
    try {
      const u = new URL(page.getURL())
      if (u.host) site = `${u.protocol === 'https:' ? '' : 'Not secure: '}${u.host.length > 48 ? '…' + u.host.slice(-47) : u.host}`
    } catch {
      /* not loaded yet */
    }
    const title = page.getTitle().replace(/\s+/g, ' ').trim()
    win.setTitle(title && title !== page.getURL() ? `${site}  |  ${title}` : site)
  }
  win.on('page-title-updated', (e) => {
    e.preventDefault()
    update()
  })
  page.on('did-navigate', update)
  page.on('did-finish-load', update)
  update()
}

/** When a page last had a notch of Ctrl + mouse wheel: that isn't a pinch. */
const notchAt = new WeakMap<WebContents, number>()

/** Every page in a browser session (tabs and the popups they open) gets the same hardening and behaviour. */
function setupPage(wc: WebContents): void {
  wc.setWebRTCIPHandlingPolicy(webRtcPolicy(wc))

  wc.setWindowOpenHandler(({ url, disposition }) => {
    // Real popups (sign-in windows and the like) need window.opener, so they stay popups.
    if (disposition === 'new-window') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          width: 520,
          height: 680,
          // Always a normal window with a title bar: that's where its address shows (see showAddress).
          frame: true,
          titleBarStyle: 'default',
          transparent: false,
          kiosk: false,
          fullscreen: false,
          alwaysOnTop: false,
          skipTaskbar: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
        }
      }
    }
    if (/^(https?|about|data|blob):/i.test(url)) {
      sendOpenTab(wc, { url, private: wc.session === incognito, background: disposition === 'background-tab' })
    }
    return { action: 'deny' }
  })

  wc.on('did-create-window', (win) => {
    const host = wc.hostWebContents ?? popupHosts.get(wc.id)
    const popup = win.webContents
    const popupId = popup.id
    if (host) popupHosts.set(popupId, host)
    popup.once('destroyed', () => popupHosts.delete(popupId))
    showAddress(win)
  })

  wc.on('context-menu', (_e, params) => contextMenu(wc, params))
  wc.on('did-navigate', (_e, url, code) => {
    if (code === 407) wc.hostWebContents?.send(BROWSER_IPC.proxyRefused, { webContentsId: wc.id, url })
  })

  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) resetCount(wc.id)
  })

  // Forward Facet's shortcuts to the window that hosts this page.
  wc.on('before-input-event', (event, input) => {
    const host = wc.hostWebContents
    if (!host || host.isDestroyed()) return
    if (extensionKey(wc, input)) return event.preventDefault()
    if (!isAppShortcut(input)) return
    event.preventDefault()
    host.send('facet:forwarded-key', {
      key: input.key,
      code: input.code,
      ctrlKey: input.control,
      metaKey: input.meta,
      shiftKey: input.shift,
      altKey: input.alt
    })
  })

  setupDark(wc)
  if (wc.session === normal) wc.on('dom-ready', () => void learnSiteSearch(wc).catch(() => undefined))

  // Ctrl + wheel zooms the page, step by step.
  wc.on('zoom-changed', (_e, dir) => {
    // A tab reports every notch twice, in the same moment.
    const now = performance.now()
    if (now - (notchAt.get(wc) ?? 0) > 5) wc.hostWebContents?.send(BROWSER_IPC.zoomStep, { webContentsId: wc.id, dir: dir === 'in' ? 1 : -1 })
    notchAt.set(wc, now)
  })

  const id = wc.id
  wc.once('destroyed', () => forgetCount(id))
}

/** Site searches found on pages you visited tell where you were: they go with the history. */
const forgetSites = (): void => void updateSettings({ siteSearches: getSettings().siteSearches.filter((s) => !s.learned) })

export function setupBrowser(): void {
  loadLibrary()
  normal = session.fromPartition(PARTITION.normal)
  incognito = session.fromPartition(PARTITION.private)
  direct = session.fromPartition(PARTITION.direct)
  viaProxy = session.fromPartition(PARTITION.proxy)
  viaTor = session.fromPartition(PARTITION.tor)
  void viaTor.setProxy(NOWHERE)
  setupSession(normal, false)
  setupSession(incognito, true)
  setupSession(direct, false)
  setupSession(viaProxy, false)
  setupSession(viaTor, true)
  applySecureDns(getSettings().secureDns)
  setupProxyLogin()
  setupIe()
  setupSignIn((ses) => ses === normal || ses === direct)
  setupExtensions(normal, (popup, owner) => {
    const id = popup.id
    popupHosts.set(id, owner)
    popup.once('destroyed', () => popupHosts.delete(id))
  }, () => void applyNetwork(getSettings()))
  ipcMain.on('auralis:swipe', (e, v: { amount: number; go?: 'back' | 'forward' }) => {
    if (!getSettings().swipeNav || !isBrowserSession(e.sender.session) || typeof v?.amount !== 'number') return
    e.sender.hostWebContents?.send(BROWSER_IPC.swipe, { webContentsId: e.sender.id, amount: v.amount, go: v.go })
  })
  ipcMain.on('auralis:pinch', (e, pinch: unknown) => {
    if (typeof pinch !== 'number' || !Number.isFinite(pinch) || !isBrowserSession(e.sender.session)) return
    if (performance.now() - (notchAt.get(e.sender) ?? 0) < 100) return
    e.sender.hostWebContents?.send(BROWSER_IPC.zoomStep, { webContentsId: e.sender.id, pinch: pinch * e.sender.getZoomFactor() }) // a zoomed page counts in bigger pixels
  })
  ipcMain.handle(BROWSER_IPC.pageProblem, async (e, id: unknown, url: unknown, code: unknown) => {
    const wc = typeof id === 'number' ? webContents.fromId(id) : undefined
    if (!wc || wc.hostWebContents !== e.sender || typeof url !== 'string' || typeof code !== 'number') return {}
    if (wc.session !== normal && wc.session !== direct) return {} // private, proxy and Tor windows: no looking around
    return pageProblem(wc.session, url, code).catch(() => ({}))
  })
  setupPageTools((wc) => isBrowserSession(wc.session))
  setupImport(bookmarksChanged)
  void applyNetwork(getSettings())

  onSettingsChange((next, prev) => {
    if (next.secureDns !== prev.secureDns) applySecureDns(next.secureDns)
    if (proxyChanged(next, prev) || next.privateTor !== prev.privateTor) void applyNetwork(next)
    if (next.adblock !== prev.adblock) setAdblockEnabled(next.adblock)
    if (next.forceDark !== prev.forceDark || next.darkExcept.join() !== prev.darkExcept.join())
      for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && isBrowserSession(wc.session)) applyDark(wc)
  })

  app.on('web-contents-created', (_e, wc) => {
    // Lock down every <webview> before it attaches: no Node, no custom preload, only our two sessions.
    wc.on('will-attach-webview', (event, prefs, params) => {
      delete prefs.preload
      prefs.nodeIntegration = false
      prefs.nodeIntegrationInSubFrames = false
      prefs.contextIsolation = true
      prefs.sandbox = true
      prefs.webSecurity = true
      prefs.allowRunningInsecureContent = false
      prefs.plugins = true // built-in PDF viewer
      const partition = params.partition
      if (!Object.values(PARTITION).includes(partition as (typeof PARTITION)[Route])) event.preventDefault()
      const own = partition === PARTITION.normal && isExtensionPage(params.src ?? '')
      if (params.src && !own && !/^(https?|about|data|file):/i.test(params.src)) event.preventDefault()
    })

    // Pages created in a browser session: tabs and their popups.
    setImmediate(() => {
      if (!wc.isDestroyed() && isBrowserSession(wc.session)) setupPage(wc)
    })
  })

  // Private browsing and Tor windows leave nothing behind: when the last such page closes, wipe the session
  // (and stop Tor if nothing else needs it).
  app.on('web-contents-created', (_e, wc) => {
    setImmediate(() => {
      if (wc.isDestroyed() || !isEphemeral(wc.session)) return
      const ses = wc.session
      wc.once('destroyed', () => {
        setTimeout(() => {
          const left = webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.session === ses)
          if (left) return
          ses.clearStorageData()
          ses.clearCache()
          ses.clearAuthCache()
          decisions.set(ses, new Map())
          if (ses === viaTor && !getSettings().privateTor) void applyNetwork(getSettings())
        }, 500)
      })
    })
  })

  setupCertificates(
    [normal, incognito, direct, viaProxy, viaTor].map((x) => ({ session: x, ephemeral: isEphemeral(x) })),
    isBrowserSession,
    isEphemeral
  )
  registerIpc()
}

function bookmarksChanged(): void {
  const list = listBookmarks()
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(BROWSER_IPC.bookmarksChanged, list)
}

function registerIpc(): void {
  ipcMain.on(BROWSER_IPC.addVisit, (_e, v) => addVisit(v ?? {}))
  ipcMain.handle(BROWSER_IPC.suggest, (_e, q) => suggest(q))
  ipcMain.handle(BROWSER_IPC.searchSuggest, (_e, q: unknown, route: unknown) => searchSuggest(q, route))
  ipcMain.handle(BROWSER_IPC.topSites, () => topSites())
  ipcMain.handle(BROWSER_IPC.bookmarks, () => listBookmarks())
  ipcMain.handle(BROWSER_IPC.toggleBookmark, (_e, v) => {
    const added = toggleBookmark(v ?? {})
    bookmarksChanged()
    return added
  })
  ipcMain.handle(BROWSER_IPC.favicon, (_e, url: unknown, route: unknown) => fetchFavicon(url, isRoute(route) ? route : 'private'))
  // A window switched to Tor (or away from it): start Tor if it isn't running, stop it once nothing needs it.
  ipcMain.handle(BROWSER_IPC.useTor, (e, on: unknown) => {
    const id = e.sender.id
    if (on !== true) torWindows.delete(id)
    else if (!torWindows.has(id)) {
      torWindows.add(id)
      e.sender.once('destroyed', () => torWindows.delete(id) && void applyNetwork(getSettings()))
    }
    return applyNetwork(getSettings())
  })
  ipcMain.handle(BROWSER_IPC.clearData, async () => {
    clearHistory()
    forgetSites()
    await clearCertExceptions()
    await Promise.all([normal, direct, viaProxy].flatMap((x) => [x.clearStorageData(), x.clearCache(), x.clearAuthCache()]))
    await restartExtensions()
  })
  ipcMain.handle(BROWSER_IPC.history, (_e, query: unknown, limit: unknown) => listHistory(query, Number(limit) || 300))
  ipcMain.on(BROWSER_IPC.historyRemove, (_e, url: unknown) => removeHistory(url))
  ipcMain.handle(BROWSER_IPC.historyClear, () => {
    clearHistory()
    forgetSites()
  })
  ipcMain.handle(BROWSER_IPC.sessionTake, async () => {
    // The first page waits for the extensions (they only join pages that open after them), but not for long.
    await Promise.race([extensionsReady, new Promise((r) => setTimeout(r, 3000))])
    return getSettings().browserRestore ? takeSession() : null
  })
  ipcMain.on(BROWSER_IPC.sessionSave, (_e, s: unknown) => saveSession(s))
  ipcMain.handle(BROWSER_IPC.proxyCheck, async (_e, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\/[^\s]{1,2000}$/i.test(url)) return ''
    return showRoute(await normal.resolveProxy(url), getSettings())
  })
  ipcMain.handle(BROWSER_IPC.proxyCheckPrivate, async (_e, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\/[^\s]{1,2000}$/i.test(url)) return ''
    return showRoute(await incognito.resolveProxy(url), getSettings())
  })
  ipcMain.handle(BROWSER_IPC.proxyTest, async (_e, url: unknown, route: unknown) => {
    const s = getSettings()
    if (typeof url !== 'string' || !/^https?:\/\/[^\s]{1,8000}$/i.test(url) || !URL.canParse(url) || !isRoute(route)) return { state: 'direct', server: '' }
    if (route === 'tor' || (route === 'private' && s.privateTor)) return { state: 'direct', server: '' }
    await networkQueue
    return tryProxy(showRoute(await sessionFor(route).resolveProxy(url), s), new URL(url), s)
  })
  ipcMain.handle(BROWSER_IPC.proxyLogin, () => loginFor(getSettings())?.user ?? null)
  ipcMain.handle(BROWSER_IPC.setProxyLogin, async (_e, v: unknown) => {
    const l = v as { user?: unknown; pass?: unknown } | null
    if (l && (typeof l.user !== 'string' || typeof l.pass !== 'string' || !l.user || l.user.length > 255 || l.pass.length > 255)) return false
    if (!saveLogin(getSettings(), l ? { user: l.user as string, pass: l.pass as string } : null)) return false
    await Promise.all([normal, incognito, viaProxy].map((x) => x.clearAuthCache()))
    await applyNetwork(getSettings())
    return true
  })
  ipcMain.handle(BROWSER_IPC.torStatus, () => torStatus())
  ipcMain.handle(BROWSER_IPC.torNewCircuits, async () => {
    if (!getSettings().privateTor && !torWindowsOpen()) return
    await useTor(await restartTor())
  })
  ipcMain.handle(BROWSER_IPC.downloads, () => listDownloads())
  ipcMain.on(BROWSER_IPC.downloadAction, (_e, id, action: DownloadAction) => downloadAction(id, action))
  ipcMain.on(BROWSER_IPC.answerPermission, (_e, id: unknown, allowed: unknown) => {
    const resolve = typeof id === 'number' ? pending.get(id) : undefined
    if (!resolve) return
    pending.delete(id as number)
    resolve(allowed === true)
  })
  ipcMain.handle(BROWSER_IPC.adblockStatus, () => adblockReady())
}

// ---------- search suggestions ----------

/** Asks the search engine over the tab's own road, without cookies. Private and Tor tabs never ask. */
async function searchSuggest(q: unknown, route: unknown): Promise<string[]> {
  const s = getSettings()
  if (!s.searchSuggestions || typeof q !== 'string' || !maySuggest(q)) return []
  if (!isRoute(route) || route === 'private' || route === 'tor') return []
  try {
    const url = SUGGEST_URLS[s.searchEngine].replace('%s', encodeURIComponent(q.trim()))
    const res = await sessionFor(route).fetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(3000) })
    if (!res.ok) return []
    const text = await res.text()
    const list = text.length < 100_000 ? (JSON.parse(text) as unknown[])[1] : null
    if (!Array.isArray(list)) return []
    const typed = q.trim().toLowerCase()
    return [...new Set(list.filter((x): x is string => typeof x === 'string' && x.length <= 120 && x.trim().toLowerCase() !== typed).map((x) => x.trim()))].slice(0, 6)
  } catch {
    return [] // no answer: the box works without them
  }
}

// ---------- favicons ----------

const faviconCache = new Map<string, string | null>()

/**
 * Downloads a site's icon through the tab's own session (its road: Tor, the proxy...) and returns it as a data
 * URL, so the UI never contacts sites itself.
 */
async function fetchFavicon(url: unknown, route: Route): Promise<string | null> {
  const isPrivate = route === 'private' || route === 'tor'
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return typeof url === 'string' && /^data:image\//.test(url) && url.length < 200_000 ? url : null
  }
  if (faviconCache.has(url)) return faviconCache.get(url)!
  let result: string | null = null
  try {
    const res = await sessionFor(route).fetch(url, { signal: AbortSignal.timeout(6000) })
    const type = res.headers.get('content-type') ?? 'image/x-icon'
    if (res.ok && type.startsWith('image/')) {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length < 150_000) result = `data:${type.split(';')[0]};base64,${buf.toString('base64')}`
    }
  } catch {
    /* no icon */
  }
  if (!isPrivate && route === 'normal') {
    if (faviconCache.size > 500) faviconCache.delete(faviconCache.keys().next().value as string)
    faviconCache.set(url, result)
  }
  return result
}
