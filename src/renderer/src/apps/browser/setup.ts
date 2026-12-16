import { useStore } from '../../store'
import { startDownloadsSync } from './downloadsStore'
import { startPageEventsSync } from './pageEvents'

/**
 * A Windows path as a file:// address. Each part is encoded, so names with "#", "%" or "?" work
 * ("C:\a\b #2.pdf" -> file:///C:/a/b%20%232.pdf; "\\server\share\x" -> file://server/share/x).
 */
export function fileUrl(path: string): string {
  const unc = path.startsWith('\\\\')
  const parts = path.replace(/^\\\\/, '').split(/[\\/]+/)
  const encoded = parts.map((p, i) => (i === 0 && /^[a-z]:$/i.test(p) ? p : encodeURIComponent(p))).join('/')
  return unc ? `file://${encoded}` : `file:///${encoded}`
}

/** Connects a Browser window to the main process before the UI renders. */
export function setupBrowserWindow(): void {
  // Shortcuts pressed inside a web page come back from the main process; replay them here.
  window.facet.onForwardedKey((k) => window.dispatchEvent(new KeyboardEvent('keydown', { ...k, bubbles: true, cancelable: true })))

  // Links a page wants opened in a new tab.
  window.facet.browser.onOpenTab((req) => useStore.getState().openTab({ url: req.url, private: req.private, background: req.background }))

  // Links passed on the command line or from other Facet apps.
  const open = (files: string[]): void => {
    for (const f of files) useStore.getState().openTab({ url: /^https?:/i.test(f) ? f : fileUrl(f) })
  }
  window.facet.onOpenFiles(open)

  startDownloadsSync()
  startPageEventsSync()
}
