import { useEffect, useRef, useState } from 'react'
import { Bookmark as BookmarkIcon, Clock, Globe, Search } from 'lucide-react'
import { SEARCH_ENGINES, toUrl, type Route, type SearchEngineId, type Suggestion } from '@shared/browser'

export interface Row {
  url: string
  label: string
  detail?: string
  favicon?: string
  kind: 'go' | 'search' | Suggestion['kind']
}

/** An address without its scheme. */
export function pretty(url: string): string {
  return url.replace(/^https:\/\//, '').replace(/^([^/]+)\/$/, '$1')
}

/** What to offer for the text typed in the address bar or on the home page, and which row is chosen. */
export function useSuggestions(engine: SearchEngineId, route: Route) {
  const [typed, setTyped] = useState('') // '' while there's nothing to suggest for
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [ideas, setIdeas] = useState<string[]>([]) // the search engine's suggestions
  const [sel, setSel] = useState(0)
  const query = useRef(0)
  const askTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(askTimer.current), [])

  const rows: Row[] = []
  if (typed) {
    const target = toUrl(typed, engine)
    const isSearch = target.startsWith(SEARCH_ENGINES[engine].url.split('%s')[0])
    rows.push(
      isSearch
        ? { url: target, label: typed, detail: `Search ${SEARCH_ENGINES[engine].name}`, kind: 'search' }
        : { url: target, label: target, detail: 'Go to address', kind: 'go' }
    )
    // Pages you know first (two of them), then the search engine's ideas, then the rest.
    const known = suggestions.filter((s) => s.url !== target)
    const page = (s: Suggestion): Row => ({ url: s.url, label: s.title || s.url, detail: pretty(s.url), favicon: s.favicon, kind: s.kind })
    rows.push(...known.slice(0, 2).map(page))
    for (const idea of ideas) rows.push({ url: SEARCH_ENGINES[engine].url.replace('%s', encodeURIComponent(idea)), label: idea, kind: 'search' })
    rows.push(...known.slice(2, ideas.length ? 4 : undefined).map(page))
  }

  const ask = (value: string): void => {
    setTyped(value.trim())
    setSel(0)
    const id = ++query.current
    clearTimeout(askTimer.current)
    if (!value.trim()) {
      setIdeas([])
      return setSuggestions([])
    }
    // The last ideas stay until new ones come, so the list doesn't jump; the wait keeps half-typed words here.
    askTimer.current = setTimeout(() => {
      window.facet.browser.searchSuggest(value, route).then((list) => id === query.current && setIdeas(list))
    }, 180)
    window.facet.browser.suggest(value).then((list) => id === query.current && setSuggestions(list))
  }

  const forget = (): void => {
    query.current++ // answers still on their way are for text that's gone
    clearTimeout(askTimer.current)
    setTyped('')
    setSuggestions([])
    setIdeas([])
  }

  /** Arrow keys; true when it was one. */
  const move = (key: string): boolean => {
    if (!rows.length || (key !== 'ArrowDown' && key !== 'ArrowUp')) return false
    setSel((i) => (key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)))
    return true
  }

  return { rows, sel, setSel, ask, forget, move }
}

export function SuggestionList({ id, rows, sel, onSelect, onPick }: { id: string; rows: Row[]; sel: number; onSelect(i: number): void; onPick(url: string): void }) {
  if (rows.length === 0) return null
  return (
    <div className="omnibox-dropdown" id={id} role="listbox" onMouseDown={(e) => e.preventDefault()}>
      {rows.map((r, i) => (
        <div
          key={r.kind + r.url}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === sel}
          className={`omnibox-row${i === sel ? ' selected' : ''}`}
          onMouseMove={() => onSelect(i)}
          onClick={() => onPick(r.url)}
        >
          <span className="omnibox-row-icon">
            {r.favicon ? (
              <img src={r.favicon} alt="" width={16} height={16} />
            ) : r.kind === 'search' ? (
              <Search size={15} />
            ) : r.kind === 'bookmark' ? (
              <BookmarkIcon size={15} />
            ) : r.kind === 'history' ? (
              <Clock size={15} />
            ) : (
              <Globe size={15} />
            )}
          </span>
          <span className="omnibox-row-label">{r.label}</span>
          {r.detail && <span className="omnibox-row-detail">{r.detail}</span>}
        </div>
      ))}
    </div>
  )
}
