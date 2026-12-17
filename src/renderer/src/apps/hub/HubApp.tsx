import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Folder, Search, Settings as SettingsIcon, X } from 'lucide-react'
import { APP_ALIASES, APPS, SUITE_APPS, type AppId } from '@shared/types'
import type { HubStatus, RecentEntry } from '@shared/recent'
import { AppIcon } from '../../components/AppIcon'
import { TitleBar } from '../../components/TitleBar'
import { useUpdates } from '../../components/UpdatePrompt'
import { SettingsPage } from '../../pages/SettingsPage'
import { useStore } from '../../store'

/** The Hub: a launcher flyout (tray icon, Win+Alt+F) and its settings window. */
export default function HubApp() {
  const view = useStore((s) => s.launch.view)
  if (view === 'flyout') return <Flyout />
  return (
    <div className="hub-settings">
      <TitleBar showName={false} actions={false}>
        <span className="titlebar-app">Facet settings</span>
      </TitleBar>
      <div className="hub-settings-body">
        <SettingsPage />
      </div>
    </div>
  )
}

type Item = { kind: 'app'; id: AppId } | { kind: 'recent'; entry: RecentEntry }

const ago = (t: number): string => {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86400) return `${Math.floor(s / 3600)} h`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days` : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Does an app match what's typed: its name, what it is ("pdf", "music"), or its id. */
function appMatches(id: AppId, q: string): boolean {
  const a = APPS[id]
  const aliases = Object.entries(APP_ALIASES)
    .filter(([, v]) => v === id)
    .map(([k]) => k)
  return [a.short, a.kind, id, ...aliases].some((w) => w.toLowerCase().includes(q))
}

function Flyout() {
  const [query, setQuery] = useState('')
  const [recent, setRecent] = useState<RecentEntry[]>([])
  const [sel, setSel] = useState(0)
  const [status, setStatus] = useState<HubStatus | null>(null)
  const recentOn = useStore((s) => s.settings.recentItems)
  const shortcutOn = useStore((s) => s.settings.hubShortcut)
  const updates = useUpdates()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const refresh = useCallback(() => {
    window.facet.recent.list().then(setRecent)
    window.facet.hub.status().then(setStatus)
  }, [])

  useEffect(() => {
    refresh()
    return window.facet.hub.onShown(() => {
      setQuery('')
      setSel(0)
      refresh()
      requestAnimationFrame(() => inputRef.current?.focus())
    })
  }, [refresh])

  const q = query.trim().toLowerCase()
  const items: Item[] = useMemo(() => {
    if (!q) return [...SUITE_APPS.map((id): Item => ({ kind: 'app', id })), ...recent.slice(0, 6).map((entry): Item => ({ kind: 'recent', entry }))]
    const apps = SUITE_APPS.filter((id) => appMatches(id, q)).map((id): Item => ({ kind: 'app', id }))
    const words = q.split(/\s+/)
    const files = recent
      .filter((r) => {
        const hay = `${r.name} ${r.path}`.toLowerCase()
        return words.every((w) => hay.includes(w))
      })
      .slice(0, 8)
      .map((entry): Item => ({ kind: 'recent', entry }))
    return [...apps, ...files]
  }, [q, recent])

  useEffect(() => setSel(0), [q])
  useEffect(() => {
    listRef.current?.querySelector('.hub-sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const open = (it: Item | undefined): void => {
    if (!it) return
    if (it.kind === 'app') window.facet.openApp(it.id)
    else window.facet.openApp(it.entry.app, [it.entry.path])
    window.facet.hub.hide()
  }

  const remove = (e: RecentEntry): void => {
    window.facet.recent.remove(e.app, e.path).then(setRecent)
  }

  const appCount = q ? items.filter((i) => i.kind === 'app').length : SUITE_APPS.length
  const onKey = (e: React.KeyboardEvent): void => {
    const last = items.length - 1
    // Without a search the apps are a grid of 5: up and down move a row.
    const inGrid = !q && sel < appCount
    if (e.key === 'ArrowDown') {
      // In the grid: a row down, else on to the recent list.
      setSel((s) => (inGrid ? (s + 5 < appCount ? s + 5 : Math.min(last, appCount)) : Math.min(last, s + 1)))
    } else if (e.key === 'ArrowUp') {
      setSel((s) => (q ? Math.max(0, s - 1) : s < appCount ? Math.max(0, s - 5) : s === appCount ? appCount - 1 : s - 1))
    }
    else if (e.key === 'ArrowRight' && inGrid) setSel((s) => Math.min(appCount - 1, s + 1))
    else if (e.key === 'ArrowLeft' && inGrid) setSel((s) => Math.max(0, s - 1))
    else if (e.key === 'Enter') open(items[sel])
    else if (e.key === 'Escape') {
      if (query) setQuery('')
      else window.facet.hub.hide()
    } else if (e.key === 'Delete' && items[sel]?.kind === 'recent' && (e.target as HTMLInputElement).selectionStart === query.length) {
      remove((items[sel] as { entry: RecentEntry }).entry)
    } else return
    e.preventDefault()
  }

  const apps = items.filter((i): i is Extract<Item, { kind: 'app' }> => i.kind === 'app')
  const files = items.filter((i): i is Extract<Item, { kind: 'recent' }> => i.kind === 'recent')
  const update = updates && (updates.status === 'available' || updates.status === 'downloading' || updates.status === 'ready') ? updates : null

  return (
    <div className="hub" onKeyDown={onKey}>
      <label className="hub-search">
        <Search size={16} />
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Open an app or a recent file"
          aria-label="Search apps and recent files"
          aria-controls="hub-results"
          aria-activedescendant={items[sel] ? `hub-item-${sel}` : undefined}
          spellCheck={false}
        />
        {query && (
          <button className="icon-btn" onClick={() => setQuery('')} aria-label="Clear">
            <X size={14} />
          </button>
        )}
      </label>

      <div className="hub-results" id="hub-results" role="listbox" aria-label="Apps and recent files" ref={listRef}>
        {apps.length > 0 && (
          <div className={q ? 'hub-rows' : 'hub-grid'}>
            {apps.map((it) => {
              const i = items.indexOf(it)
              const a = APPS[it.id]
              return (
                <button
                  key={it.id}
                  id={`hub-item-${i}`}
                  role="option"
                  aria-selected={sel === i}
                  className={`${q ? 'hub-row' : 'hub-app'}${sel === i ? ' hub-sel' : ''}`}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => open(it)}
                  title={`${a.kind}: ${a.tagline}`}
                >
                  <AppIcon app={it.id} size={q ? 22 : 34} tile />
                  <span className="hub-name">{a.short}</span>
                  {q && <span className="hub-meta">{a.kind}</span>}
                </button>
              )
            })}
          </div>
        )}

        {files.length > 0 && (
          <>
            <div className="hub-label">{q ? 'Recent files' : 'Recent'}</div>
            <div className="hub-rows">
              {files.map((it) => {
                const i = items.indexOf(it)
                const e = it.entry
                return (
                  <div key={`${e.app}:${e.path}`} className={`hub-row${sel === i ? ' hub-sel' : ''}`} onMouseEnter={() => setSel(i)}>
                    <button id={`hub-item-${i}`} role="option" aria-selected={sel === i} className="hub-row-main" onClick={() => open(it)} title={e.path}>
                      <span className="hub-file-icon">
                        {e.isDir ? <Folder size={15} /> : null}
                        <AppIcon app={e.app} size={e.isDir ? 11 : 18} className={e.isDir ? 'hub-badge' : undefined} />
                      </span>
                      <span className="hub-name">{e.name}</span>
                      <span className="hub-meta">
                        {APPS[e.app].short} · {ago(e.at)}
                      </span>
                    </button>
                    <button className="icon-btn hub-remove" onClick={() => remove(e)} aria-label={`Remove ${e.name} from the recent list`} title="Remove from the list (Delete)">
                      <X size={13} />
                    </button>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {q && items.length === 0 && <div className="hub-empty">No app or recent file matches “{query.trim()}”.</div>}
        {!q && recent.length === 0 && (
          <div className="hub-empty">{recentOn ? 'Files and folders you open in Facet apps show up here.' : 'Recent items are off. Turn them on in Settings.'}</div>
        )}
      </div>

      <footer className="hub-foot">
        <button className="hub-foot-btn" onClick={() => window.facet.hub.openSettings()}>
          <SettingsIcon size={14} /> Settings
        </button>
        <span className="spacer" />
        {update ? (
          <button className="hub-update" onClick={() => window.facet.hub.openSettings()}>
            <Download size={13} />
            {update.status === 'ready' ? `${update.version} ready to install` : update.status === 'downloading' ? `Downloading ${update.percent ?? 0}%` : `Update ${update.version}`}
          </button>
        ) : (
          status && !status.shortcutError && shortcutOn && <kbd className="hub-kbd">{status.shortcutLabel}</kbd>
        )}
      </footer>
    </div>
  )
}
