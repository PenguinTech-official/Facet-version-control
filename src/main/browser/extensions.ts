import { app, BrowserWindow, dialog, ipcMain, nativeImage, webContents, type Extension, type ProxyConfig, type Session, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { BITWARDEN_STORE_ID, BROWSER_IPC, type ExtensionInfo } from '@shared/browser'
import { JsonFile } from '../jsonFile'
import { accessNow, announced, missing, proxyConfig, usesServer, type Access } from './extensionApis'
import { fetchFromStore } from './webStore'

/**
 * Chrome extensions in normal tabs (never private, proxy or Tor ones). Electron runs their scripts;
 * electron-chrome-extensions adds what Electron leaves out (tabs, the toolbar button, menus). Each one lives in its own
 * folder under Auralis' data. That folder must keep its place: Chrome makes an extension's id from it, and its data
 * (a signed-in vault) belongs to that id.
 */

interface Saved {
  key: string
  name: string
  version: string
  enabled: boolean
  /** "bitwarden": kept up to date from Bitwarden's own releases; "store": from the Chrome Web Store. */
  source: 'bitwarden' | 'file' | 'store'
  /** Its id in the store. */
  id?: string
  /** The version that wants more access than you agreed to. */
  asks?: string
  /** On the address bar. Unset: only Bitwarden is. */
  pinned?: boolean
  /** Access you allowed after adding it. */
  granted?: string[]
  /** The proxy it set (as chrome.proxy has it). Kept, so a VPN also covers the first page after a restart. */
  proxy?: unknown
  checked?: number
}

/** What we use of the library's inside: it has no public way to open a pop-up at our own button. */
interface Inside {
  api: {
    browserAction: {
      getState(): { actions: { id: string; title?: string; text?: string; tabs: Record<string, { text?: string; title?: string }> }[] }
      getPopupUrl(id: string, tabId: number): string | undefined
      handleCRXRequest(r: { url: string }): Response
      observers: Set<{ isDestroyed(): boolean; send(): void }>
      activateClick(d: { extensionId: string }): void
    }
  }
  ctx: {
    store: { addWindow(win: BrowserWindow): void; windowToActiveTab: WeakMap<object, WebContents>; tabDetailsCache: Map<number, { active: boolean }>; tabs: Set<WebContents> }
    router: { listeners: Map<string, { extensionId: string }[]>; handle(name: string, run: (ev: { extension: Extension }, ...args: unknown[]) => unknown, opts?: { permission?: string }): void; sendEvent(id: string, name: string, ...args: unknown[]): void }
  }
}

type Host = Pick<ElectronChromeExtensions, 'addTab' | 'selectTab' | 'getContextMenuItems'> & Inside

interface Anchor {
  x: number
  y: number
  width: number
}

const run = promisify(execFile)
const root = (): string => join(app.getPath('userData'), 'extensions')
let ses: Session
let list: Saved[] = []
let file: JsonFile<Saved[]>
let host: Host | null = null
let onPopup: (popup: WebContents, owner: WebContents) => void = () => undefined
/** key -> the running extension. */
const loaded = new Map<string, Extension>()
/** An Auralis window's UI -> the page it shows (null: the home page). */
const activePage = new Map<number, number | null>()
const waiting: { ui: number; done(wc: WebContents): void }[] = []
const ownWindows = new Set<BrowserWindow>()
let popup: { win: BrowserWindow; id: string } | null = null
let closedAt = { id: '', at: 0 }

// ---------- access and proxies ----------

let networkChanged: () => void = () => undefined
let asking = false
const failed = new Set<string>()
const savedOf = (e: Extension): Saved | undefined => list.find((x) => loaded.get(x.key)?.id === e.id)

/** The proxy an extension set for normal tabs. The last one that asked has it. */
const withProxy = (): Saved | undefined => list.find((x) => x.enabled && x.proxy !== undefined && !failed.has(x.key))
export function extensionProxy(): ProxyConfig | null {
  const x = withProxy()
  return x ? proxyConfig(x.proxy) : null
}

function setProxy(x: Saved, value: unknown): void {
  if (value !== undefined) for (const o of list) if (o !== x) delete o.proxy
  if (value === undefined) delete x.proxy
  else x.proxy = value
  file.save()
  networkChanged()
  const e = loaded.get(x.key)
  if (e && host) host.ctx.router.sendEvent(e.id, 'proxy.settings.onChange', proxyState(e))
  changed()
}
function proxyState(e: Extension): object {
  const now = withProxy()
  const mine = now && loaded.get(now.key)?.id === e.id
  return { value: now?.proxy ?? { mode: 'system' }, levelOfControl: mine ? 'controlled_by_this_extension' : now ? 'controlled_by_other_extensions' : 'controllable_by_this_extension', incognitoSpecific: false }
}

const signIns = new Map<string, (v: { authCredentials?: { username?: unknown; password?: unknown } }) => void>()
/** Waits until an extension's background script listens: it may still be starting, right after Auralis did. */
async function listening(e: Extension, event: string): Promise<void> {
  const ready = (): boolean => !!host?.ctx.router.listeners.get(event)?.some((l) => l.extensionId === e.id)
  if (ready()) return
  await ses.serviceWorkers.startWorkerForScope(e.url).catch(() => undefined)
  for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 100))
}

/** The sign-in for an extension's proxy server, from that extension. null: not its server, or it didn't answer. */
export function extensionLogin(host_: string, port: number, realm: string, url: string): Promise<{ user: string; pass: string } | null> | null {
  const x = withProxy()
  const e = x && loaded.get(x.key)
  if (!host || !x || !e || !usesServer(x.proxy, host_, port)) return null
  const requestId = randomUUID()
  return new Promise((resolve) => {
    const end = setTimeout(() => signIns.delete(requestId) && resolve(null), 15_000)
    signIns.set(requestId, (v) => {
      clearTimeout(end)
      signIns.delete(requestId)
      const c = v?.authCredentials
      resolve(typeof c?.username === 'string' && typeof c.password === 'string' ? { user: c.username, pass: c.password } : null)
    })
    void listening(e, 'webRequest.onAuthRequired').then(() => host!.ctx.router.sendEvent(e.id, 'webRequest.onAuthRequired', { requestId, url, method: 'GET', type: 'main_frame', frameId: 0, parentFrameId: -1, tabId: -1, timeStamp: Date.now(), scheme: 'basic', realm, isProxy: true, challenger: { host: host_, port }, statusCode: 407, statusLine: 'HTTP/1.1 407' }))
  })
}

/** Asks you for access an extension doesn't have yet. What you agreed to already isn't asked again. */
async function requestAccess(e: Extension, want: Access): Promise<boolean> {
  const x = savedOf(e)
  if (!x) return false
  const more = missing(accessNow(e, x.granted ?? []), want)
  if (!more.length) return true
  if (!announced(e, more)) throw new Error('Permissions request includes undeclared permission')
  if (asking) return false
  asking = true
  try {
    const win = auralisWindow()
    const box: Electron.MessageBoxOptions = { type: 'question', title: 'Auralis', message: `${x.name} asks for more access`, detail: more.join('\n'), buttons: ['Allow', 'Not now'], defaultId: 1, cancelId: 1, noLink: true }
    if ((await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))).response !== 0) return false
  } finally {
    asking = false
    if (popup && !popup.win.isDestroyed()) popup.win.focus()
  }
  x.granted = [...new Set([...(x.granted ?? []), ...more])]
  file.save()
  host?.ctx.router.sendEvent(e.id, 'permissions.onAdded', { permissions: want?.permissions ?? [], origins: want?.origins ?? [] })
  return true
}

function addApis(h: Host): void {
  const on = (name: string, run: (e: Extension, ...args: never[]) => unknown, permission?: string): void =>
    h.ctx.router.handle(name, (ev: { extension: Extension }, ...args: unknown[]) => run(ev.extension, ...(args as never[])), { permission })
  const access = (e: Extension): Required<Access> => accessNow(e, savedOf(e)?.granted ?? [])
  on('permissions.contains', (e, want: Access) => missing(access(e), want).length === 0)
  on('permissions.getAll', (e) => access(e))
  on('permissions.request', (e, want: Access) => requestAccess(e, want))
  on('permissions.remove', (e, what: Access) => {
    const x = savedOf(e)
    const gone = [...(what?.permissions ?? []), ...(what?.origins ?? [])]
    if (!x || !gone.every((g) => x.granted?.includes(g))) return false
    x.granted = x.granted!.filter((g) => !gone.includes(g))
    file.save()
    return true
  })
  on('proxy.settings.get', (e) => proxyState(e), 'proxy')
  on(
    'proxy.settings.set',
    (e, d: { value?: unknown; scope?: string }) => {
      const x = savedOf(e)
      if (!x || (d?.scope && d.scope !== 'regular')) return // private tabs are never an extension's
      if (!proxyConfig(d?.value)) throw new Error('Invalid proxy settings')
      setProxy(x, d.value)
    },
    'proxy'
  )
  on('proxy.settings.clear', (e) => {
    const x = savedOf(e)
    if (x?.proxy !== undefined) setProxy(x, undefined)
  }, 'proxy')
  on('webRequest.authAnswer', (_e, id: string, v: { authCredentials?: object }) => signIns.get(id)?.(v), 'webRequestAuthProvider')
  // Auralis sets this itself: with an extension's proxy, calls between browsers can't go around it.
  const rtc = (): object => ({ value: extensionProxy() ? 'disable_non_proxied_udp' : 'default_public_interface_only', levelOfControl: 'controlled_by_this_extension' })
  on('privacy.webRTC.get', rtc, 'privacy')
  on('privacy.webRTC.set', () => undefined, 'privacy')
  on('privacy.webRTC.clear', () => undefined, 'privacy')
}

/** Resolves once the installed extensions run, so the first page already has them. */
export let extensionsReady: Promise<unknown> = Promise.resolve()

const manifestOf = (dir: string): Record<string, unknown> | null => {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
    return m && (m.manifest_version === 3 || m.manifest_version === 2) && typeof m.name === 'string' && typeof m.version === 'string' ? m : null
  } catch {
    return null
  }
}

/** "__MSG_name__" -> the text in the extension's own language file. */
function plainName(dir: string, m: Record<string, unknown>): string {
  const name = String(m.name)
  const key = /^__MSG_(.+)__$/.exec(name)?.[1]
  if (!key) return name.slice(0, 80)
  if (typeof m.short_name === 'string' && !m.short_name.startsWith('__MSG_')) return m.short_name.slice(0, 80)
  try {
    const t = JSON.parse(readFileSync(join(dir, '_locales', String(m.default_locale ?? 'en').replace(/[^\w-]/g, ''), 'messages.json'), 'utf8')) as Record<string, { message?: string }>
    return Object.entries(t).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1].message?.slice(0, 80) ?? key
  } catch {
    return key
  }
}

let telling = false
/** Tells the windows to read the list again: once for several changes, and only windows whose page still exists. */
function changed(): void {
  if (telling) return
  telling = true
  setTimeout(() => {
    telling = false
    for (const id of activePage.keys()) {
      const ui = webContents.fromId(id)
      if (ui && !ui.isDestroyed()) ui.send(BROWSER_IPC.extensionsChanged)
    }
  }, 30)
}

// ---------- running ----------

/** Starts the library with the first extension: without one, pages get nothing added. */
async function start(): Promise<Host> {
  if (host) return host
  // Only now, with the app ready: loading it earlier would register its scheme over Facet's own.
  const { ElectronChromeExtensions } = await import('electron-chrome-extensions')
  const own = (when: string): void => {
    for (const type of ['frame', 'service-worker'] as const) ses.registerPreloadScript({ id: `auralis-${when}-${type}`, type, filePath: join(app.getAppPath(), 'out/preload/extension.js') })
  }
  own('before')
  const h = new ElectronChromeExtensions({
    session: ses,
    createTab: async (d) => {
      const win = auralisWindow()
      const url = d.url || 'about:blank'
      if (!win) throw new Error('No window')
      const tab = new Promise<WebContents>((resolve, reject) => {
        const w = { ui: win.webContents.id, done: resolve }
        waiting.push(w)
        setTimeout(() => {
          const i = waiting.indexOf(w)
          if (i >= 0) waiting.splice(i, 1)
          reject(new Error('The tab did not open'))
        }, 8000)
      })
      win.webContents.send(BROWSER_IPC.openTab, { url, private: false, background: d.active === false })
      win.focus()
      return [await tab, win]
    },
    // Also called while a tab is already going away (closed by the user, or put to sleep). So look again a moment
    // later: only a tab that is still there was closed by an extension. Closing it right here would hang Auralis.
    removeTab: (tab, win) => {
      const id = tab.id
      setTimeout(() => {
        if (webContents.fromId(id) !== tab || tab.isDestroyed()) return
        if (ownWindows.has(win as BrowserWindow)) !win.isDestroyed() && win.close()
        else tab.hostWebContents?.send(BROWSER_IPC.extensionTab, { webContentsId: id, action: 'close' })
      }, 50)
    },
    selectTab: () => undefined,
    // Only the page itself counts as loading, as in Chrome. A frame opening in it (such as Bitwarden's own list) doesn't:
    // Bitwarden would draw its list again, and wipe the new password it was offering.
    assignTabDetails: (d, tab) => void (d.status = tab.isLoadingMainFrame() ? 'loading' : 'complete'),
    createWindow: async (d) => {
      const url = Array.isArray(d.url) ? d.url[0] : d.url
      const parent = auralisWindow()
      const win = new BrowserWindow({
        width: Math.min(Math.max(d.width ?? 420, 300), 1400),
        height: Math.min(Math.max(d.height ?? 640, 300), 1000),
        autoHideMenuBar: true,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      ownWindows.add(win)
      win.on('closed', () => ownWindows.delete(win))
      if (parent) onPopup(win.webContents, parent.webContents)
      h.addTab(win.webContents, win)
      if (url) void win.loadURL(url).catch(() => undefined)
      return win
    },
    // Only windows an extension opened itself: never one of Auralis' own.
    removeWindow: (win) => {
      setTimeout(() => ownWindows.has(win as BrowserWindow) && !win.isDestroyed() && win.close(), 50)
    },
    requestPermissions: (ext, p) => requestAccess(ext, p as Access)
  }) as unknown as Host
  own('after')
  addApis(h)
  h.api.browserAction.observers.add({ isDestroyed: () => false, send: changed })
  // When an extension opens its own pop-up, it goes where ours do.
  h.api.browserAction.activateClick = (d) => {
    const win = auralisWindow()
    if (win) openPopup(win, d.extensionId)
  }
  host = h
  for (const id of activePage.keys()) addWindow(webContents.fromId(id))
  for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() === 'webview') track(wc)
  // A VPN looks for another server when its own stops answering.
  app.on('web-contents-created', (_e, wc) =>
    wc.on('did-fail-load', (_ev, code, text) => {
      const x = wc.session === ses ? withProxy() : undefined
      const e = x && loaded.get(x.key)
      if (e && (code === -111 || code === -118 || code === -130)) h.ctx.router.sendEvent(e.id, 'proxy.onProxyError', { fatal: true, error: `net::${text}`, details: '' })
    })
  )
  return h
}

const auralisWindow = (): BrowserWindow | null => {
  const mine = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !w.webContents.isDestroyed() && activePage.has(w.webContents.id))
  return mine.find((w) => w.isFocused()) ?? mine.find((w) => w === popup?.win.getParentWindow()) ?? mine[0] ?? null
}

/** Extensions need to know a window before it has a tab: without one, Bitwarden's own buttons do nothing. */
function addWindow(ui?: WebContents): void {
  const win = ui && !ui.isDestroyed() ? BrowserWindow.fromWebContents(ui) : null
  if (host && win) host.ctx.store.addWindow(win)
}

/** Tells the extensions about a tab. */
function track(wc: WebContents): void {
  const ui = wc.hostWebContents
  const win = ui && BrowserWindow.fromWebContents(ui)
  if (!host || !win || wc.session !== ses) return
  host.addTab(wc, win)
  setActive(ui) // adding a tab makes it the active one, also when it opened in the background
}

/** The page a window shows is the tab extensions work on; on the home page there's none (so nothing hidden is filled). */
function setActive(ui: WebContents): void {
  if (!host || ui.isDestroyed()) return
  addWindow(ui)
  const win = BrowserWindow.fromWebContents(ui)
  const id = activePage.get(ui.id)
  if (!win || id === undefined) return
  const wc = id === null ? undefined : webContents.fromId(id)
  if (wc && !wc.isDestroyed() && host.ctx.store.tabs.has(wc)) host.selectTab(wc)
  else {
    host.ctx.store.windowToActiveTab.delete(win)
    for (const [tabId, d] of host.ctx.store.tabDetailsCache) if (webContents.fromId(tabId)?.hostWebContents === ui) d.active = false
  }
  changed()
}

async function load(x: Saved): Promise<boolean> {
  try {
    await start()
    loaded.set(x.key, await ses.extensions.loadExtension(join(root(), x.key)))
    if (failed.delete(x.key) && x.proxy !== undefined) networkChanged()
    return true
  } catch (e) {
    console.error('[extensions]', x.name, e)
    failed.add(x.key)
    if (x.proxy !== undefined) networkChanged()
    return false
  }
}

function unload(key: string): void {
  const e = loaded.get(key)
  if (!e) return
  if (popup?.id === e.id) popup.win.close()
  loaded.delete(key)
  ses.extensions.removeExtension(e.id)
}

/** After the browsing data is cleared, extensions start again: their background scripts were part of it. */
export async function restartExtensions(): Promise<void> {
  for (const x of list.filter((v) => loaded.has(v.key))) {
    unload(x.key)
    await load(x)
  }
  changed()
}

/** Whether a tab may show this address: a page of a running extension. */
export const isExtensionPage = (url: string): boolean => {
  const id = /^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1]
  return !!id && [...loaded.values()].some((e) => e.id === id)
}

export const extensionMenu = (wc: WebContents, p: Electron.ContextMenuParams): Electron.MenuItem[] => {
  try {
    // Bitwarden has its button, its shortcuts and its list in the page: it stays out of this menu.
    return host && wc.session === ses && loaded.size > 0 ? host.getContextMenuItems(wc, p).filter((m) => m.label !== 'Bitwarden') : []
  } catch {
    return []
  }
}

/** Shortcuts extensions ask for (Ctrl+Shift+L fills a sign-in with Bitwarden), unless Auralis uses them itself. */
const TAKEN = new Set(['t', 'n', 'b', 'o', 'p', 'i', 'r', 'k', 'tab', 'j', 'c', 'v', 'z'])
export function extensionKey(wc: WebContents, input: Electron.Input): boolean {
  if (!host || wc.session !== ses || input.type !== 'keyDown' || !(input.control || input.alt)) return false
  const key = (/^Digit\d$/.test(input.code) ? input.code.slice(5) : input.key).toLowerCase()
  if (input.control && TAKEN.has(key)) return false
  for (const e of loaded.values()) {
    const commands = (e.manifest as { commands?: Record<string, { suggested_key?: { default?: string; windows?: string } }> }).commands ?? {}
    for (const [name, c] of Object.entries(commands)) {
      const parts = (c.suggested_key?.windows ?? c.suggested_key?.default ?? '').toLowerCase().split('+')
      if (parts.length < 3 || parts.at(-1) !== key) continue // two keys only (Ctrl+L) belong to Auralis and the page
      if (parts.includes('ctrl') !== input.control || parts.includes('shift') !== input.shift || parts.includes('alt') !== input.alt) continue
      const win = wc.hostWebContents && BrowserWindow.fromWebContents(wc.hostWebContents)
      if (/^_execute_(action|browser_action)$/.test(name)) {
        if (win) openPopup(win, e.id)
      } else host.ctx.router.sendEvent(e.id, 'commands.onCommand', name, host.ctx.store.tabDetailsCache.get(wc.id))
      return true
    }
  }
  return false
}

// ---------- the pop-up ----------

/** An extension's pop-up, above its button. It's a window of its own, so it can stand over the page. */
function openPopup(parent: BrowserWindow, id: string, at?: Anchor): void {
  if (!host) return
  if (popup) {
    const same = popup.id === id
    popup.win.close()
    if (same) return
  }
  // Pressing the button while its pop-up is open: the press took the focus, which closed it just now.
  if (closedAt.id === id && Date.now() - closedAt.at < 250) return
  const page = activePage.get(parent.webContents.id)
  const url = host.api.browserAction.getPopupUrl(id, page ?? -1)
  if (!url) {
    if (page) host.ctx.router.sendEvent(id, 'browserAction.onClicked', host.ctx.store.tabDetailsCache.get(page))
    return
  }
  if (!url.startsWith(`chrome-extension://${id}/`)) return
  const box = parent.getContentBounds()
  const anchor = at && at.width > 0 ? at : { x: box.width / 2, y: box.height - 60, width: 0 }
  const win = new BrowserWindow({
    parent,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    width: 380,
    height: 600,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, enablePreferredSizeMode: true }
  })
  popup = { win, id }
  onPopup(win.webContents, parent.webContents)
  const place = (w: number, h: number): void => {
    if (win.isDestroyed()) return
    const width = Math.round(Math.min(Math.max(w, 200), 800))
    const height = Math.round(Math.min(Math.max(h, 80), 600, Math.max(200, anchor.y - 18)))
    const x = Math.min(Math.max(anchor.x + anchor.width / 2 - width / 2, 8), Math.max(8, box.width - width - 8))
    win.setBounds({ x: Math.round(box.x + x), y: Math.round(box.y + Math.max(8, anchor.y - height - 10)), width, height })
  }
  place(380, 600)
  let shown = false
  const show = (): void => {
    if (shown || win.isDestroyed()) return
    shown = true
    win.show()
  }
  // While it loads, a pop-up reports the size of a thin strip: until it has settled only a real size counts. It shows
  // soon in any case, so a click never seems to do nothing.
  let size = { width: 0, height: 0 }
  let settled = false
  const fit = (): void => {
    const real = size.width > 200 && size.height > 80
    if (real || (settled && size.width > 0)) place(size.width, size.height)
    if (real) show()
  }
  win.webContents.on('preferred-size-changed', (_e, now) => {
    size = now
    fit()
  })
  win.webContents.once('did-finish-load', () =>
    setTimeout(() => {
      settled = true
      fit()
      show()
    }, 1500)
  )
  setTimeout(show, 700)
  win.on('blur', () => {
    if (!win.webContents.isDevToolsOpened() && !asking) win.close()
  })
  win.on('closed', () => {
    closedAt = { id, at: Date.now() }
    if (popup?.win === win) popup = null
  })
  win.loadURL(url).catch(() => !win.isDestroyed() && win.close())
}

// ---------- adding, updating, removing ----------

/** Unpacks a .zip or .crx with Windows' own tar (which refuses paths that lead out of the folder). */
async function unpack(archive: string, dir: string): Promise<void> {
  let from = archive
  const bytes = readFileSync(archive)
  if (bytes.subarray(0, 4).toString('latin1') === 'Cr24') {
    // A .crx is a ZIP after a signature block.
    const v = bytes.readUInt32LE(4)
    const at = v === 3 ? 12 + bytes.readUInt32LE(8) : v === 2 ? 16 + bytes.readUInt32LE(8) + bytes.readUInt32LE(12) : -1
    if (at < 0 || at >= bytes.length) throw new Error('damaged')
    from = join(dir, '..', `${randomUUID()}.zip`)
    await writeFile(from, bytes.subarray(at))
  }
  try {
    await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', from, '-C', dir], { windowsHide: true, timeout: 60_000 })
  } finally {
    if (from !== archive) await rm(from, { force: true })
  }
}

/** The folder with manifest.json: the folder itself, or the only one in it. */
async function manifestDir(dir: string): Promise<string | null> {
  if (existsSync(join(dir, 'manifest.json'))) return dir
  const inside = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory())
  return inside.length === 1 && existsSync(join(dir, inside[0].name, 'manifest.json')) ? join(dir, inside[0].name) : null
}

const RELEASES = 'https://api.github.com/repos/bitwarden/clients/releases?per_page=60'
interface Release {
  tag_name: string
  draft: boolean
  prerelease: boolean
  assets: { name: string; browser_download_url: string; digest?: string; size: number }[]
}

/** Bitwarden's newest version for Chrome, checked against the fingerprint GitHub gives for it. null: `than` is the newest. */
async function fetchBitwarden(dir: string, than?: string): Promise<string | null> {
  const res = await ses.fetch(RELEASES, { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const release = ((await res.json()) as Release[]).find((r) => /^browser-v[\d.]+$/.test(r.tag_name) && !r.draft && !r.prerelease)
  const version = release?.tag_name.slice('browser-v'.length)
  const asset = release?.assets.find((a) => a.name === `dist-chrome-${version}.zip` || a.name === `bit-dist-chrome-${version}.zip`)
  if (!version || !asset || !asset.digest?.startsWith('sha256:') || asset.size > 150e6) throw new Error('No release found')
  if (version === than) return null
  const zip = await ses.fetch(asset.browser_download_url, { credentials: 'omit', signal: AbortSignal.timeout(300_000) })
  if (!zip.ok) throw new Error(`GitHub answered ${zip.status}`)
  const bytes = Buffer.from(await zip.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== asset.digest.slice(7)) throw new Error("The download doesn't match Bitwarden's fingerprint")
  const path = join(root(), `${randomUUID()}.zip`)
  await writeFile(path, bytes)
  try {
    await unpack(path, dir)
  } finally {
    await rm(path, { force: true })
  }
  if (!manifestOf(dir)) throw new Error('The download is damaged')
  return version
}

/** What an extension wants to do, as its manifest says. */
function accessOf(m: Record<string, unknown>): string[] {
  const scripts = Array.isArray(m.content_scripts) ? (m.content_scripts as { matches?: unknown[] }[]).flatMap((c) => c?.matches ?? []) : []
  return [...new Set([m.permissions, m.host_permissions].flatMap((v) => (Array.isArray(v) ? v : [])).concat(scripts))].filter((p): p is string => typeof p === 'string')
}
const everywhere = (access: string[]): boolean => access.some((p) => p === '<all_urls>' || /^(\*|https?):\/\/\*\//.test(p))

/** Puts an extension from the Web Store in this folder. null: `than` is the newest. */
async function fetchStore(dir: string, id: string, than?: string): Promise<string | null> {
  const got = await fetchFromStore(ses, id, than)
  if (!got) return null
  const path = join(root(), `${randomUUID()}.crx`)
  await writeFile(path, got.bytes)
  try {
    await unpack(path, dir)
  } finally {
    await rm(path, { force: true })
  }
  const m = manifestOf(dir)
  if (!m) throw new Error('The download is damaged')
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...m, key: got.key }, null, 2))
  await rm(join(dir, '_metadata'), { recursive: true, force: true }) // Chrome's own notes about the file
  return String(m.version)
}

let adding = false
async function add(what: unknown, owner: BrowserWindow | null): Promise<string> {
  if (adding) return 'Another extension is being added.'
  adding = true
  await mkdir(root(), { recursive: true })
  const temp = join(root(), `new-${randomUUID()}`)
  const storeId = typeof what === 'string' ? (/^store:([a-p]{32})$/.exec(what)?.[1] ?? '') : ''
  /** It's here already: this is the newer version that wants more access. */
  const older = storeId ? list.find((x) => x.id === storeId) : undefined
  try {
    let source: Saved['source'] = 'file'
    let from = temp
    if (what === 'bitwarden') {
      if (list.some((x) => x.source === 'bitwarden')) return 'Bitwarden is already here.'
      source = 'bitwarden'
      await mkdir(temp)
      await fetchBitwarden(temp)
    } else if (storeId) {
      if (older && !older.asks) return `${older.name} is already here.`
      if (storeId === BITWARDEN_STORE_ID && list.some((x) => x.source === 'bitwarden')) return 'Bitwarden is already here.'
      source = 'store'
      await mkdir(temp)
      await fetchStore(temp, storeId)
    } else {
      const folder = what === 'folder'
      const opts: Electron.OpenDialogOptions = folder
        ? { title: 'Choose an unpacked extension', properties: ['openDirectory'] }
        : { title: 'Choose an extension', properties: ['openFile'], filters: [{ name: 'Chrome extensions', extensions: ['zip', 'crx'] }] }
      const r = await (owner ? dialog.showOpenDialog(owner, opts) : dialog.showOpenDialog(opts))
      if (r.canceled || !r.filePaths[0]) return ''
      if (folder) from = r.filePaths[0]
      else {
        await mkdir(temp)
        await unpack(r.filePaths[0], temp)
      }
    }
    const dir = await manifestDir(from)
    const m = dir && manifestOf(dir)
    if (!dir || !m) return "That isn't a Chrome extension."
    if (m.theme) return "That's a theme for Chrome: it can't change how Auralis looks."
    const name = plainName(dir, m)
    if (source !== 'bitwarden') {
      const access = accessOf(m)
      const sites = everywhere(access)
      const box: Electron.MessageBoxOptions = {
        type: 'warning',
        title: 'Auralis',
        message: older ? `The new version of ${name} wants more access. Update it?` : `Add ${name}?`,
        detail: `${sites ? 'It can read and change everything on every website you visit, passwords included.' : 'It can work on some of the pages you visit.'} ${access.includes('proxy') ? ' It can send your browsing through its own servers.' : ''} Only add extensions you trust. Some need parts of Chrome that Auralis doesn't have.\n\nIt asks for: ${access.join(', ') || 'nothing special'}`,
        buttons: [older ? 'Update' : 'Add', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      }
      if ((await (owner ? dialog.showMessageBox(owner, box) : dialog.showMessageBox(box))).response !== 0) return ''
    }
    if (older) {
      await rm(join(root(), `${older.key}.next`), { recursive: true, force: true })
      await rename(temp, join(root(), `${older.key}.next`))
      unload(older.key)
      await swapIn(older)
      if (older.enabled) await load(older)
      return ''
    }
    const key = source === 'bitwarden' ? 'bitwarden' : `x-${randomUUID().slice(0, 8)}`
    const target = join(root(), key)
    await rm(target, { recursive: true, force: true })
    if (dir === temp) await rename(temp, target)
    else await cp(dir, target, { recursive: true })
    const x: Saved = { key, name, version: String(m.version), enabled: true, source, checked: Date.now(), ...(storeId && { id: storeId }) }
    if (!(await load(x))) {
      await rm(target, { recursive: true, force: true })
      return `${name} doesn't run in Auralis.`
    }
    list.push(x)
    file.save()
    return ''
  } catch (e) {
    console.error('[extensions] add', e)
    if (storeId) return `Couldn't get it from the Web Store: ${e instanceof Error ? e.message : e}.`
    return what === 'bitwarden' ? `Couldn't get Bitwarden: ${e instanceof Error ? e.message : e}.` : "That file couldn't be opened."
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    adding = false
    changed()
  }
}

/** Newer versions are fetched beside the running ones and take their place at the next start. */
async function updateAll(): Promise<void> {
  for (const x of [...list]) await update(x)
}

async function update(x: Saved): Promise<void> {
  if (x.source === 'file' || Date.now() - (x.checked ?? 0) < 24 * 3600_000) return
  const temp = join(root(), `new-${randomUUID()}`)
  try {
    await mkdir(temp)
    const version = x.source === 'store' ? await fetchStore(temp, x.id!, x.version) : await fetchBitwarden(temp, x.version)
    x.checked = Date.now()
    file.save()
    if (!version || !list.includes(x)) return
    if (x.source === 'store') {
      // More access than you agreed to: it waits for your yes, in Settings.
      const had = accessOf(manifestOf(join(root(), x.key)) ?? {})
      if (accessOf(manifestOf(temp) ?? {}).some((p) => !had.includes(p))) {
        x.asks = version
        file.save()
        changed()
        return
      }
    }
    await rm(join(root(), `${x.key}.next`), { recursive: true, force: true })
    await rename(temp, join(root(), `${x.key}.next`))
  } catch (e) {
    console.warn('[extensions] update', e) // tried again at the next start
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function swapIn(x: Saved): Promise<void> {
  const now = join(root(), x.key)
  const next = `${now}.next`
  const old = `${now}.old`
  if (!existsSync(now) && existsSync(old)) await rename(old, now) // stopped halfway last time
  const m = existsSync(next) && manifestOf(next)
  if (!m) return
  await rm(old, { recursive: true, force: true })
  await rename(now, old)
  try {
    await rename(next, now)
  } catch (e) {
    await rename(old, now)
    throw e
  }
  x.version = String(m.version)
  delete x.asks
  file.save()
  await rm(old, { recursive: true, force: true })
}

const icons = new Map<string, string>()
function icon(id: string, page: number | null | undefined): string {
  if (!host) return ''
  // The library draws it (extensions change theirs: Bitwarden's has a lock while it's locked).
  const url = `crx://extension-icon/${id}/32/2${page ? `?tabId=${page}` : ''}`
  try {
    const res = host.api.browserAction.handleCRXRequest({ url })
    if (res.ok) void res.arrayBuffer().then((b) => {
      const img = nativeImage.createFromBuffer(Buffer.from(b))
      const data = img.isEmpty() ? '' : img.toDataURL()
      if (data && icons.get(id) !== data) {
        icons.set(id, data)
        changed()
      }
    })
  } catch {
    /* it keeps the icon it had */
  }
  return icons.get(id) ?? ''
}

function info(ui: number): ExtensionInfo[] {
  const page = activePage.get(ui)
  const actions = loaded.size && host ? host.api.browserAction.getState().actions : []
  return list.map((x) => {
    const e = loaded.get(x.key)
    const a = e && actions.find((v) => v.id === e.id)
    const text = (page && a?.tabs[page]?.text) || a?.text || ''
    return { key: x.key, id: e?.id ?? '', name: x.name, version: x.version, enabled: x.enabled, running: !!e, button: !!a, pinned: x.pinned ?? x.key === 'bitwarden', proxy: withProxy() === x, store: x.id, asks: !!x.asks, icon: e ? icon(e.id, page) : '', badge: String(text).slice(0, 4) }
  })
}

/** An Auralis window that uses extensions (or shows them in Settings). */
function watch(ui: WebContents): void {
  const id = ui.id
  activePage.set(id, null)
  ui.once('destroyed', () => {
    activePage.delete(id)
    // With the last Auralis window gone, windows of extensions don't keep it running.
    if (activePage.size === 0) setTimeout(() => ownWindows.forEach((w) => !w.isDestroyed() && w.close()), 50)
  })
}

export function setupExtensions(session: Session, popupOpened: (popup: WebContents, owner: WebContents) => void, network: () => void): void {
  ses = session
  networkChanged = network
  onPopup = popupOpened
  file = new JsonFile('extensions.json', () => list, 100)
  const saved = file.read()
  if (Array.isArray(saved)) {
    list = (saved as Saved[]).filter((x) => x && /^(bitwarden|x-[0-9a-f]{8})$/.test(x.key) && typeof x.name === 'string' && typeof x.version === 'string' && (x.source !== 'store' || /^[a-p]{32}$/.test(x.id ?? '')))
  }

  app.on('web-contents-created', (_e, wc) => {
    wc.on('did-attach-webview', (_ev, page) => {
      track(page)
      if (page.session !== ses) return
      const i = waiting.findIndex((w) => w.ui === wc.id)
      if (i >= 0) waiting.splice(i, 1)[0].done(page)
    })
  })

  extensionsReady = (async () => {
    for (const x of list) {
      if (x.source !== 'file') await swapIn(x).catch((e) => console.error('[extensions] swap', e))
      if (x.enabled) await load(x)
    }
    changed()
  })()
  setTimeout(() => void updateAll(), 20_000)

  ipcMain.handle(BROWSER_IPC.extensions, (e) => {
    if (!activePage.has(e.sender.id)) watch(e.sender)
    return info(e.sender.id)
  })
  ipcMain.on(BROWSER_IPC.activePage, (e, id: unknown) => {
    if (!activePage.has(e.sender.id)) watch(e.sender)
    activePage.set(e.sender.id, typeof id === 'number' && webContents.fromId(id)?.hostWebContents === e.sender ? id : null)
    setActive(e.sender)
  })
  ipcMain.on(BROWSER_IPC.extensionClick, (e, id: unknown, at: Partial<Anchor> | undefined) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || ![...loaded.values()].some((x) => x.id === id)) return
    const ok = at && [at.x, at.y, at.width].every((n) => typeof n === 'number' && Number.isFinite(n))
    openPopup(win, id as string, ok ? (at as Anchor) : undefined)
  })
  ipcMain.handle(BROWSER_IPC.extensionAdd, (e, what: unknown) => add(what, BrowserWindow.fromWebContents(e.sender)))
  ipcMain.handle(BROWSER_IPC.extensionEnable, async (_e, key: unknown, on: unknown) => {
    const x = list.find((v) => v.key === key)
    if (!x) return
    x.enabled = on === true
    if (!x.enabled) {
      unload(x.key)
      if (x.proxy !== undefined) setProxy(x, undefined)
    }
    else if (!loaded.has(x.key)) await load(x)
    file.save()
    changed()
  })
  ipcMain.handle(BROWSER_IPC.extensionPin, (_e, key: unknown, on: unknown) => {
    const x = list.find((v) => v.key === key)
    if (!x) return
    x.pinned = on === true
    file.save()
    changed()
  })
  ipcMain.handle(BROWSER_IPC.extensionRemove, async (_e, key: unknown) => {
    const x = list.find((v) => v.key === key)
    if (!x) return
    const id = loaded.get(x.key)?.id
    unload(x.key)
    list = list.filter((v) => v !== x)
    file.save()
    if (x.proxy !== undefined) networkChanged()
    changed()
    if (id) await ses.clearStorageData({ origin: `chrome-extension://${id}` }).catch(() => undefined)
    for (const end of ['', '.next', '.old']) await rm(join(root(), x.key + end), { recursive: true, force: true }).catch(() => undefined)
  })
}
