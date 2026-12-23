import type { SavedSession } from '@shared/browser'
import { useStore, type ClosedTab } from '../../store'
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

const CLOSED_KEY = 'facet.auralis.closed'

/** Ctrl Shift T works after a restart too, as in Firefox (normal tabs only; private ones are never listed). */
function keepClosedTabs(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') as unknown
    if (Array.isArray(saved)) {
      const closed = saved
        .filter((c): c is ClosedTab => !!c && typeof c === 'object' && typeof c.url === 'string' && /^https?:/.test(c.url) && typeof c.title === 'string')
        .slice(0, 300)
        .map((c) => ({ url: c.url, title: c.title, favicon: typeof c.favicon === 'string' ? c.favicon : undefined, pinned: c.pinned === true }))
      useStore.setState({ closed })
    }
  } catch {
    /* a damaged list: start empty */
  }
  useStore.subscribe((s, prev) => {
    if (s.closed !== prev.closed) localStorage.setItem(CLOSED_KEY, JSON.stringify(s.closed))
  })
}

/** Connects a Browser window to the main process before the UI renders. */
export async function setupBrowserWindow(): Promise<void> {
  // Shortcuts pressed inside a web page come back from the main process; replay them here.
  window.facet.onForwardedKey((k) => window.dispatchEvent(new KeyboardEvent('keydown', { ...k, bubbles: true, cancelable: true })))

  const { privateWindow } = useStore.getState()

  // Links a page wants opened in a new tab; "Open link in private window" from a normal window opens one.
  window.facet.browser.onOpenTab((req) => {
    if (req.private && !privateWindow) window.facet.openWindow('private', req.url)
    else useStore.getState().openTab({ url: req.url, background: req.background })
  })

  // Links passed on the command line or from other Facet apps.
  const open = (files: string[]): void => {
    for (const f of files) useStore.getState().openTab({ url: /^https?:/i.test(f) ? f : fileUrl(f), groupId: undefined })
  }
  window.facet.onOpenFiles(open)

  // The first window of a start continues where you left off, when that's on in Settings: the tab you were on
  // last comes back (with its space), not every tab. A private window keeps nothing and restores nothing.
  const session = privateWindow ? null : await window.facet.browser.takeSession().catch(() => null)
  if (session?.tabs.length) {
    const last = session.tabs[Math.min(Math.max(session.active, 0), session.tabs.length - 1)]
    useStore.getState().restore([last], session.groups.filter((g) => g.id === last.groupId), 0)
  }

  // Started with a link (another app opened one, such as a sign-in page): show it, in place of the blank tab.
  const { launch, tabs } = useStore.getState()
  if (launch.files.length > 0) {
    const blank = session?.tabs.length ? null : tabs[0]
    open(launch.files)
    if (blank) useStore.setState((s) => ({ tabs: s.tabs.filter((t) => t !== blank) }))
  }
  if (!privateWindow) {
    startSessionSave()
    keepClosedTabs()
    // The other tabs from last time aren't lost: Ctrl Shift T brings them back, pinned ones first.
    if (session && session.tabs.length > 1) {
      const at = Math.min(Math.max(session.active, 0), session.tabs.length - 1)
      const others = session.tabs.filter((_, i) => i !== at).map((t) => ({ url: t.url, title: t.title, favicon: t.favicon, pinned: t.pinned }))
      useStore.setState((s) => ({ closed: [...others.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)), ...s.closed].slice(0, Math.max(25, others.length)) }))
    }
  }

  startDownloadsSync()
  startPageEventsSync()
}
