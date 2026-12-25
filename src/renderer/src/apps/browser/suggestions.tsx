import { useEffect, useRef, useState } from 'react'
import { Bookmark as BookmarkIcon, Clock, Globe, Search } from 'lucide-react'
import { SEARCH_ENGINES, findSites, siteHost, toUrl, type Route, type SearchEngineId, type SiteSearch, type Suggestion } from '@shared/browser'
import { useStore } from '../../store'

export interface Row {
  url: string
  label: string
  detail?: string
  favicon?: string
  kind: 'go' | 'search' | 'site' | Suggestion['kind']
  /** Choosing it searches in this site instead of opening an address. */
  site?: SiteSearch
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
  /** Searching in one site: what's typed goes there. */
  const [site, setSite] = useState<SiteSearch | null>(null)
  const own = useStore((s) => s.settings.siteSearches)
  const query = useRef(0)
  const askTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(askTimer.current), [])

  const rows: Row[] = []
  const sites = typed && !site ? findSites(typed, own) : []
  const siteRow = (s: SiteSearch, tab = false): Row => ({ url: `site:${s.host}`, label: `Search ${s.name}`, detail: tab ? 'Press Tab' : s.host, kind: 'site', site: s })
  if (site) {
    if (typed) {
      rows.push({ url: siteUrl(site, typed), label: typed, detail: `Search ${site.name}`, kind: 'search' })
      const inside = suggestions.filter((s) => siteHost(s.url) === site.host || siteHost(s.url).endsWith(`.${site.host}`))
      rows.push(...inside.map((s): Row => ({ url: s.url, label: s.title || s.url, detail: pretty(s.url), favicon: s.favicon, kind: s.kind })))
    }
  } else if (typed.startsWith('@') && sites.length) rows.push(...sites.slice(0, 8).map((s, i) => siteRow(s, i === 0)))
  else if (typed) {
    const target = toUrl(typed, engine)
    const isSearch = target.startsWith(SEARCH_ENGINES[engine].url.split('%s')[0])
    rows.push(
      isSearch
        ? { url: target, label: typed, detail: `Search ${SEARCH_ENGINES[engine].name}`, kind: 'search' }
        : { url: target, label: target, detail: 'Go to address', kind: 'go' }
    )
    if (sites[0]) rows.push(siteRow(sites[0], true))
    // Pages you know first (two of them), then the search engine's ideas, then the rest.
    const known = suggestions.filter((s) => s.url !== target)
    const page = (s: Suggestion): Row => ({ url: s.url, label: s.title || s.url, detail: pretty(s.url), favicon: s.favicon, kind: s.kind })
    rows.push(...known.slice(0, 2).map(page))
    for (const idea of ideas) rows.push({ url: SEARCH_ENGINES[engine].url.replace('%s', encodeURIComponent(idea)), label: idea, kind: 'search' })
    rows.push(...known.slice(2, ideas.length ? 4 : undefined).map(page))
  }

  /** Takes what's typed; answers with what the box should show. */
  const ask = (value: string): string => {
    // "@youtube " goes into the site right away, and so does "@youtube cats" when pasted.
    const at = !site && /^(@\S+)\s(.*)$/.exec(value)
    const named = at && findSites(at[1], own)[0]
    if (named) {
      enter(named)
      setTyped(at[2].trim())
      return at[2]
    }
    setTyped(value.trim())
    setSel(0)
    const id = ++query.current
    clearTimeout(askTimer.current)
    if (!value.trim()) {
      setIdeas([])
      setSuggestions([])
      return value
    }
    // The last ideas stay until new ones come, so the list doesn't jump; the wait keeps half-typed words here.
    // In a site, the words are for that site only.
    if (!site)
      askTimer.current = setTimeout(() => {
        window.facet.browser.searchSuggest(value, route).then((list) => id === query.current && setIdeas(list))
      }, 180)
    window.facet.browser.suggest(value).then((list) => id === query.current && setSuggestions(list))
    return value
  }

  const clear = (): void => {
    query.current++ // answers still on their way are for text that's gone
    clearTimeout(askTimer.current)
    setTyped('')
    setSuggestions([])
    setIdeas([])
    setSel(0)
  }
  const enter = (s: SiteSearch): string => {
    clear()
    setSite(s)
    return ''
  }

  const forget = (): void => {
    clear()
    setSite(null)
  }

  /** Arrow keys, Tab into a site and Backspace out of it; true when it was one of these. */
  const move = (key: string, text: string, setText: (t: string) => void): boolean => {
    const target = rows[sel]?.site ?? sites[0]
    if (key === 'Tab' && !site && target) return setText(enter(target)), true
    if (key === 'Backspace' && site && !text) return setSite(null), true
    if (!rows.length || (key !== 'ArrowDown' && key !== 'ArrowUp')) return false
    setSel((i) => (key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)))
    return true
  }

  /** Where Enter goes. '' when it only went into a site (or nothing was typed). */
  const resolve = (text: string, row: Row | undefined, setText: (t: string) => void): string => {
    if (row?.site) return setText(enter(row.site)), ''
    if (row) return row.url
    return site ? siteUrl(site, text.trim()) : toUrl(text, engine)
  }

  return { rows, sel, setSel, ask, forget, move, resolve, site }
}

/** The site's results for these words; without words, the site itself. */
const siteUrl = (s: SiteSearch, words: string): string => (words ? s.url.replace('%s', encodeURIComponent(words)) : `${new URL(s.url.replace('%s', 'x')).origin}/`)

export function SuggestionList({ id, rows, sel, onSelect, onPick }: { id: string; rows: Row[]; sel: number; onSelect(i: number): void; onPick(row: Row): void }) {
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
          onClick={() => onPick(r)}
        >
          <span className="omnibox-row-icon">
            {r.favicon ? (
              <img src={r.favicon} alt="" width={16} height={16} />
            ) : r.kind === 'search' || r.kind === 'site' ? (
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
