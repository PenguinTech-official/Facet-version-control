import { useEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, History, Search, Trash2, X } from 'lucide-react'
import type { HistoryEntry } from '@shared/browser'
import { useStore } from '../../store'
import { useBookmarks } from './pageEvents'

const host = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

const dayLabel = (t: number): string => {
  const d = new Date(t)
  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (t >= start) return 'Today'
  if (t >= start - 86_400_000) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

const time = (t: number): string => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** Opens a page: in the current tab if it's a new (blank) tab, otherwise in a new tab next to it. */
function openPage(url: string, newTab: boolean): void {
  const s = useStore.getState()
  const current = s.tabs.find((t) => t.id === s.activeId)
  const blank = !newTab && current && !current.current && !current.url && !current.private ? current : null
  s.openTab({ url })
  if (blank) s.closeTab(blank.id) // the page takes the blank tab's place
}

function PanelShell({ title, icon, query, setQuery, onClose, children, actions }: {
  title: string
  icon: React.ReactNode
  query: string
  setQuery(q: string): void
  onClose(): void
  children: React.ReactNode
  actions?: React.ReactNode
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <aside className="rail-panel" role="dialog" aria-label={title} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <div className="rail-panel-head">
        {icon}
        <strong>{title}</strong>
        {actions}
        <button className="icon-btn" aria-label={`Close ${title.toLowerCase()}`} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <label className="rail-panel-search">
        <Search size={14} aria-hidden />
        <input ref={ref} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${title.toLowerCase()}`} aria-label={`Search ${title.toLowerCase()}`} spellCheck={false} />
      </label>
      <div className="rail-panel-list">{children}</div>
    </aside>
  )
}

export function HistoryPanel({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<HistoryEntry[] | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    let live = true
    const t = setTimeout(() => void window.facet.browser.history(query, 400).then((h) => live && setItems(h)), query ? 120 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query])

  const days = useMemo(() => {
    const out: { label: string; items: HistoryEntry[] }[] = []
    for (const h of items ?? []) {
      const label = dayLabel(h.lastVisit)
      if (out[out.length - 1]?.label !== label) out.push({ label, items: [] })
      out[out.length - 1].items.push(h)
    }
    return out
  }, [items])

  const remove = (url: string): void => {
    window.facet.browser.removeHistory(url)
    setItems((list) => list?.filter((h) => h.url !== url) ?? null)
  }

  return (
    <PanelShell
      title="History"
      icon={<History size={16} />}
      query={query}
      setQuery={setQuery}
      onClose={onClose}
      actions={
        confirmClear ? (
          <span className="rail-panel-confirm">
            Clear all?
            <button className="btn danger" onClick={() => void window.facet.browser.clearHistory().then(() => (setItems([]), setConfirmClear(false)))}>
              Clear
            </button>
            <button className="btn" onClick={() => setConfirmClear(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className="icon-btn" title="Clear history" aria-label="Clear history" disabled={!items?.length} onClick={() => setConfirmClear(true)}>
            <Trash2 size={15} />
          </button>
        )
      }
    >
      {items && !items.length && <p className="rail-panel-empty">{query ? 'Nothing in your history matches that.' : 'Pages you visit show up here. Private tabs are never kept.'}</p>}
      {days.map((d) => (
        <section key={d.label}>
          <h3 className="rail-panel-day">{d.label}</h3>
          {d.items.map((h) => (
            <div key={h.url} className="rail-panel-row" role="button" tabIndex={0} title={h.url} onClick={(e) => openPage(h.url, e.ctrlKey)} onAuxClick={(e) => e.button === 1 && openPage(h.url, true)} onKeyDown={(e) => e.key === 'Enter' && openPage(h.url, false)}>
              {h.favicon ? <img src={h.favicon} alt="" width={16} height={16} /> : <span className="rail-panel-noicon" />}
              <span className="rail-panel-text">
                <span className="rail-panel-title">{h.title || host(h.url)}</span>
                <span className="rail-panel-sub">{host(h.url)}</span>
              </span>
              <span className="rail-panel-time">{time(h.lastVisit)}</span>
              <button className="rail-panel-del" aria-label={`Remove ${h.title || h.url} from history`} title="Remove from history" onClick={(e) => (e.stopPropagation(), remove(h.url))}>
                <X size={13} />
              </button>
            </div>
          ))}
        </section>
      ))}
    </PanelShell>
  )
}

export function BookmarksPanel({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState('')
  const bookmarks = useBookmarks((s) => s.bookmarks)
  const list = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return bookmarks.filter((b) => words.every((w) => (b.url + ' ' + b.title).toLowerCase().includes(w)))
  }, [bookmarks, query])

  return (
    <PanelShell title="Bookmarks" icon={<Bookmark size={16} />} query={query} setQuery={setQuery} onClose={onClose}>
      {!list.length && <p className="rail-panel-empty">{query ? 'No bookmark matches that.' : 'Press Ctrl+D or the star in the address bar to bookmark a page.'}</p>}
      {list.map((b) => (
        <div key={b.url} className="rail-panel-row" role="button" tabIndex={0} title={b.url} onClick={(e) => openPage(b.url, e.ctrlKey)} onAuxClick={(e) => e.button === 1 && openPage(b.url, true)} onKeyDown={(e) => e.key === 'Enter' && openPage(b.url, false)}>
          {b.favicon ? <img src={b.favicon} alt="" width={16} height={16} /> : <span className="rail-panel-noicon" />}
          <span className="rail-panel-text">
            <span className="rail-panel-title">{b.title || host(b.url)}</span>
            <span className="rail-panel-sub">{host(b.url)}</span>
          </span>
          <button
            className="rail-panel-del"
            aria-label={`Remove bookmark ${b.title || b.url}`}
            title="Remove bookmark"
            onClick={(e) => {
              e.stopPropagation()
              void window.facet.browser.toggleBookmark({ url: b.url, title: b.title })
            }}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ))}
    </PanelShell>
  )
}
