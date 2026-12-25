import { app, ipcMain, utilityProcess, webContents, type Session } from 'electron'
import { createRequire } from 'node:module'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { stripTracking } from '@shared/browser'
import { needsEarlyScripts } from '@shared/earlyScripts'
import { getSettings } from '../settings'
import buildFiltersPath from './buildFilters?modulePath'

/**
 * Ad and tracker blocking built on Ghostery's filter engine (EasyList, EasyPrivacy and more).
 *
 * The library's own `enableBlockingInSession` can only be used for one session, so
 * Facet runs its own request pipeline: one place that decides, per request, whether
 * to block, whether the site is allowlisted, and whether to strip tracking parameters.
 */

const LIST_MAX_AGE = 3 * 24 * 60 * 60 * 1000

let blocker: ElectronBlocker | null = null
let loading: Promise<void> | null = null
/** Unique blocked addresses per page. Counting unique URLs keeps scripts that retry in a loop from inflating the number. */
const blockedUrls = new Map<number, Set<string>>()
const pendingSend = new Set<number>()

export function adblockReady(): boolean {
  return blocker !== null
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Is blocking on for the page shown in this webContents? */
function activeFor(webContentsId: number | undefined): boolean {
  const s = getSettings()
  if (!s.adblock || !blocker) return false
  if (webContentsId === undefined) return true
  const wc = webContents.fromId(webContentsId)
  const host = wc && !wc.isDestroyed() ? hostOf(wc.getURL()) : ''
  return !host || !s.adblockAllow.includes(host)
}

/** Makes a fresh filter file in a helper process (see buildFilters.ts). */
function buildFilters(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(buildFiltersPath, [file], { serviceName: 'Auralis filter lists' })
    const slow = setTimeout(() => child.kill(), 120_000)
    child.once('exit', (code) => {
      clearTimeout(slow)
      if (code === 0) resolve()
      else reject(new Error('The filter lists could not be built'))
    })
  })
}

async function useFilters(file: string): Promise<void> {
  const b = ElectronBlocker.deserialize(new Uint8Array(await readFile(file)))
  b.on('request-blocked', (request) => countBlocked(request.tabId, request.url))
  b.on('request-redirected', (request) => countBlocked(request.tabId, request.url))
  blocker = b
  console.log('[adblock] filters loaded')
}

function loadBlocker(): Promise<void> {
  if (!loading) {
    const cache = join(app.getPath('userData'), 'adblock-engine-full.bin')
    loading = (async () => {
      const made = (await stat(cache).catch(() => null))?.mtimeMs ?? 0
      // The file from last time works right away (unless it was made by another version), also while a newer one is made.
      if (made) await useFilters(cache).catch(() => undefined)
      if (blocker && Date.now() - made < LIST_MAX_AGE) return
      await buildFilters(cache)
      await useFilters(cache)
    })().catch((err) => {
      loading = null // try again next time a session is set up or the setting is toggled
      console.error('[adblock] could not load filter lists:', err)
    })
  }
  return loading
}

function countBlocked(webContentsId: number | undefined, url: string): void {
  if (webContentsId === undefined || webContentsId < 0) return
  let set = blockedUrls.get(webContentsId)
  if (!set) blockedUrls.set(webContentsId, (set = new Set()))
  if (set.has(url) || set.size >= 10_000) return
  set.add(url)
  if (pendingSend.has(webContentsId)) return
  pendingSend.add(webContentsId) // batch updates: at most one message every 250 ms per page
  setTimeout(() => {
    pendingSend.delete(webContentsId)
    const wc = webContents.fromId(webContentsId)
    const host = wc?.hostWebContents
    if (host && !host.isDestroyed()) host.send('browser:blocked-count', { webContentsId, count: blockedUrls.get(webContentsId)?.size ?? 0 })
  }, 250)
}

const repeatCounts = new Map<number, Map<string, number>>()

function countRepeat(webContentsId: number | undefined, url: string): number {
  if (webContentsId === undefined) return 0
  let m = repeatCounts.get(webContentsId)
  if (!m) repeatCounts.set(webContentsId, (m = new Map()))
  if (m.size > 5000) m.clear()
  const n = (m.get(url) ?? 0) + 1
  m.set(url, n)
  return n
}

export function resetCount(webContentsId: number): void {
  blockedUrls.delete(webContentsId)
  repeatCounts.delete(webContentsId)
  const host = webContents.fromId(webContentsId)?.hostWebContents
  if (host && !host.isDestroyed()) host.send('browser:blocked-count', { webContentsId, count: 0 })
}

export function forgetCount(webContentsId: number): void {
  blockedUrls.delete(webContentsId)
  repeatCounts.delete(webContentsId)
}

/**
 * What the filters want done inside a page. The library would run its scripts itself, all in one scope: there the second one
 * that has a "JSONPath" of its own fails, which on YouTube left the ads in and stopped the player. Here each has its own.
 */
function pageRules(url: string, event: { frameId: number; processId: number }, msg?: unknown): { css: string; scripts: string[] } {
  let css = ''
  const scripts: string[] = []
  const sender = { insertCSS: (c: string) => (css += c), executeJavaScript: (s: string) => scripts.push(`(function () {${s}\n})();0`) }
  const collect = { sender, frameId: event.frameId, processId: event.processId } as unknown as Electron.IpcMainInvokeEvent
  void blocker?.onInjectCosmeticFilters(collect, url, msg as never) // does its work before it returns
  return { css, scripts }
}

let ipcRegistered = false

/** Connects a browsing session to the request pipeline. */
export function attachSession(ses: Session): void {
  if (getSettings().adblock) loadBlocker()

  if (!ipcRegistered) {
    ipcRegistered = true
    // Cosmetic filtering: hides ad placeholders inside pages. The preload script asks for the rules.
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
      if (!blocker || !activeFor(event.sender.id)) return
      const { css, scripts } = pageRules(url, event, msg)
      if (css) void event.sender.insertCSS(css, { cssOrigin: 'user' }).catch(() => undefined)
      if (!msg && needsEarlyScripts(url)) return // it has them already, see preload/adblock.ts
      for (const s of scripts) void event.sender.executeJavaScript(s, true).catch(() => undefined)
    })
    ipcMain.on('auralis:page-scripts', (event, url: string) => {
      event.returnValue = blocker && activeFor(event.sender.id) ? pageRules(url, event).scripts : []
    })
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', (event) =>
      blocker ? blocker.onIsMutationObserverEnabled(event) : false
    )
  }
  try {
    const require = createRequire(__filename)
    ses.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') })
    ses.registerPreloadScript({ type: 'frame', filePath: join(app.getAppPath(), 'out/preload/adblock.js') })
  } catch (err) {
    console.warn('[adblock] cosmetic filtering unavailable:', err)
  }

  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    // Remove tracking parameters from links the user follows.
    if (details.resourceType === 'mainFrame' && getSettings().stripTracking) {
      const clean = stripTracking(details.url)
      if (clean) return callback({ redirectURL: clean })
    }
    if (blocker && activeFor(details.webContentsId)) {
      return blocker.onBeforeRequest(details, (response) => {
        if (!response.cancel) return callback(response)
        // Some ad scripts retry a blocked request forever. After 20 tries, answer slowly so the loop crawls.
        const repeats = countRepeat(details.webContentsId, details.url)
        if (repeats > 20) setTimeout(() => callback(response), 3000)
        else callback(response)
      })
    }
    callback({})
  })

  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
    if (blocker && activeFor(details.webContentsId)) return blocker.onHeadersReceived(details, callback)
    callback({})
  })
}

/** Called when the adblock setting changes. */
export function setAdblockEnabled(on: boolean): void {
  if (on) loadBlocker()
}
