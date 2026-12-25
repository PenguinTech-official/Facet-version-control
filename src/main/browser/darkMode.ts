import type { WebContents } from 'electron'
import { darkFor } from '@shared/browser'
import { getSettings } from '../settings'

/**
 * Dark pages for sites that have no dark look of their own: Chromium's own darkening, which leaves pictures and pages that
 * are dark already alone. It can only be switched per tab through the page's debugging channel, open just while it's needed.
 */
const dark = new WeakSet<WebContents>()

export function applyDark(wc: WebContents, url = wc.getURL()): void {
  if (wc.isDestroyed()) return
  const want = darkFor(url, getSettings())
  if (want === dark.has(wc)) return
  try {
    if (want) {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      dark.add(wc)
      wc.debugger.sendCommand('Emulation.setAutoDarkModeOverride', { enabled: true }).catch(() => dark.delete(wc))
    } else {
      dark.delete(wc)
      if (wc.debugger.isAttached()) wc.debugger.detach() // takes the darkening with it
    }
  } catch (e) {
    dark.delete(wc)
    console.warn('[dark]', e)
  }
}

export function setupDark(wc: WebContents): void {
  wc.debugger.on('detach', () => dark.delete(wc))
  // Before the page draws, so it doesn't flash.
  wc.on('did-start-navigation', (d) => d.isMainFrame && !d.isSameDocument && applyDark(wc, d.url))
  wc.on('did-navigate', () => applyDark(wc))
}
