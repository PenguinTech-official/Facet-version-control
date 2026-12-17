import type { SavedSession } from '@shared/browser'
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

/** Saves this window's tabs and spaces (not private tabs) a moment after they change. */
function startSessionSave(): void {
  let timer = 0
  let last = ''
  const save = (): void => {
    const { tabs, groups, activeId } = useStore.getState()
    const kept = tabs.filter((t) => !t.private && /^https?:/.test(t.current ?? t.url ?? ''))
    const session: SavedSession = {
      tabs: kept.map((t) => ({ url: (t.current ?? t.url)!, title: t.title, favicon: t.favicon, pinned: t.pinned, muted: t.muted, groupId: t.groupId })),
      groups: groups.map((g) => ({ id: g.id, name: g.name, color: g.color, collapsed: g.collapsed })),
      active: Math.max(0, kept.findIndex((t) => t.id === activeId))
    }
    const json = JSON.stringify(session)
    if (json === last) return
    last = json
    window.facet.browser.saveSession(session)
  }
  useStore.subscribe((s, prev) => {
    if (s.tabs === prev.tabs && s.groups === prev.groups && s.activeId === prev.activeId) return
    clearTimeout(timer)
    timer = window.setTimeout(save, 800)
  })
  window.addEventListener('beforeunload', save)
}

/** Connects a Browser window to the main process before the UI renders. */
export async function setupBrowserWindow(): Promise<void> {
  // Shortcuts pressed inside a web page come back from the main process; replay them here.
  window.facet.onForwardedKey((k) => window.dispatchEvent(new KeyboardEvent('keydown', { ...k, bubbles: true, cancelable: true })))

  // Links a page wants opened in a new tab.
  window.facet.browser.onOpenTab((req) => useStore.getState().openTab({ url: req.url, private: req.private, background: req.background }))

  // Links passed on the command line or from other Facet apps.
  const open = (files: string[]): void => {
    for (const f of files) useStore.getState().openTab({ url: /^https?:/i.test(f) ? f : fileUrl(f), groupId: undefined })
  }
  window.facet.onOpenFiles(open)

  // The first window of a start continues where you left off (restored tabs load when you open them).
  const session = await window.facet.browser.takeSession().catch(() => null)
  if (session?.tabs.length) useStore.getState().restore(session.tabs, session.groups, session.active)

  // Started with a link (another app opened one, such as a sign-in page): show it, in place of the blank tab.
  const { launch, tabs } = useStore.getState()
  if (launch.files.length > 0) {
    const blank = session?.tabs.length ? null : tabs[0]
    open(launch.files)
    if (blank) useStore.setState((s) => ({ tabs: s.tabs.filter((t) => t !== blank) }))
  }
  startSessionSave()

  startDownloadsSync()
  startPageEventsSync()
}
