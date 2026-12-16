import { app, ipcMain, webContents, type Session } from 'electron'
import { createRequire } from 'node:module'
import { rmSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { stripTracking } from '@shared/browser'
import { getSettings } from '../settings'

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

function loadBlocker(): Promise<void> {
  if (!loading) {
    const cache = join(app.getPath('userData'), 'adblock-engine-full.bin')
    // The library reuses its cache forever; drop it after a few days so filter lists stay current.
    try {
      if (Date.now() - statSync(cache).mtimeMs > LIST_MAX_AGE) rmSync(cache)
    } catch {
      /* no cache yet */
    }
    // "Full" = ads, trackers and annoyances, including uBlock Origin's lists with their
    // harmless stand-in responses, which stop many pages from retrying blocked requests.
    loading = ElectronBlocker.fromPrebuiltFull(fetch, {
      path: cache,
      read: async (p) => new Uint8Array(await readFile(p)),
      write: (p, data) => writeFile(p, data)
    })
      .then((b) => {
        blocker = b
        b.on('request-blocked', (request) => countBlocked(request.tabId, request.url))
        b.on('request-redirected', (request) => countBlocked(request.tabId, request.url))
        console.log('[adblock] filters loaded')
      })
      .catch((err) => {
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

let ipcRegistered = false

/** Connects a browsing session to the request pipeline. */
export function attachSession(ses: Session): void {
  if (getSettings().adblock) loadBlocker()

  if (!ipcRegistered) {
    ipcRegistered = true
    // Cosmetic filtering: hides ad placeholders inside pages. The preload script asks for the rules.
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
      if (!blocker || !activeFor(event.sender.id)) return
      return blocker.onInjectCosmeticFilters(event, url, msg)
    })
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', (event) =>
      blocker ? blocker.onIsMutationObserverEnabled(event) : false
    )
  }
  try {
    const require = createRequire(__filename)
    ses.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') })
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
