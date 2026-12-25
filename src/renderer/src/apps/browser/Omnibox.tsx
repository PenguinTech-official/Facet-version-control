import { forwardRef, useEffect, useRef, useState } from 'react'
import { Bookmark as BookmarkIcon, Clock, Globe, Lock, Search, Star, TriangleAlert, VenetianMask } from 'lucide-react'
import { SEARCH_ENGINES, toUrl, type Route, type SearchEngineId, type Suggestion } from '@shared/browser'
import { useStore } from '../../store'
import { TorBadge } from './TorBadge'

const useTorOn = (): boolean => useStore((s) => s.settings.privateTor)

interface Props {
  url: string
  isPrivate: boolean
  route: Route
  engine: SearchEngineId
  bookmarked: boolean
  canBookmark: boolean
  /** An https site trusted only because you accepted its certificate. */
  certAccepted?: boolean
  zoom: number
  onNavigate(url: string): void
  onToggleBookmark(): void
  onResetZoom(): void
}

interface Row {
  url: string
  label: string
  detail?: string
  favicon?: string
  kind: 'go' | 'search' | Suggestion['kind']
}

/** Shows the address without the scheme when the box isn't being edited. */
function pretty(url: string): string {
  return url.replace(/^https:\/\//, '').replace(/^([^/]+)\/$/, '$1')
}

export const Omnibox = forwardRef<HTMLInputElement, Props>(function Omnibox(props, ref) {
  const { url, isPrivate, engine, bookmarked, canBookmark, zoom, onNavigate, onToggleBookmark, onResetZoom } = props
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [sel, setSel] = useState(0)
  const [editing, setEditing] = useState(false)
  const [ideas, setIdeas] = useState<string[]>([]) // the search engine's suggestions
  const query = useRef(0)
  const askTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(askTimer.current), [])

  useEffect(() => {
    if (!focused) setText(pretty(url))
  }, [url, focused])

  const typed = text.trim()
  const rows: Row[] = []
  if (editing && typed) {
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

  const change = (value: string): void => {
    setText(value)
    setEditing(true)
    setSel(0)
    const id = ++query.current
    clearTimeout(askTimer.current)
    if (!value.trim()) {
      setIdeas([])
      return setSuggestions([])
    }
    // The last ideas stay until new ones come, so the list doesn't jump; the wait keeps half-typed words here.
    askTimer.current = setTimeout(() => {
      window.facet.browser.searchSuggest(value, props.route).then((list) => id === query.current && setIdeas(list))
    }, 180)
    window.facet.browser.suggest(value).then((list) => id === query.current && setSuggestions(list))
  }

  const forget = (): void => {
    query.current++ // answers still on their way are for text that's gone
    clearTimeout(askTimer.current)
    setSuggestions([])
    setIdeas([])
  }

  const go = (target: string): void => {
    if (!target) return
    setEditing(false)
    forget()
    ;(document.activeElement as HTMLElement | null)?.blur()
    onNavigate(target)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown' && rows.length) setSel((i) => Math.min(i + 1, rows.length - 1))
    else if (e.key === 'ArrowUp' && rows.length) setSel((i) => Math.max(i - 1, 0))
    else if (e.key === 'Enter') go(rows[sel]?.url ?? toUrl(typed, engine))
    else if (e.key === 'Escape') {
      setEditing(false)
      setText(url)
      e.currentTarget.blur()
    } else return
    e.preventDefault()
  }

  const secure = url.startsWith('https://') && !props.certAccepted
  const insecure = url.startsWith('http://') || (url.startsWith('https://') && !!props.certAccepted)
  const torOn = useTorOn()
  const StateIcon = isPrivate ? VenetianMask : secure ? Lock : insecure ? TriangleAlert : Search

  return (
    <div className={`omnibox${focused ? ' focused' : ''}${isPrivate ? ' private' : ''}`}>
      <span className={`omnibox-state${insecure ? ' warn' : ''}`} title={isPrivate ? 'Private tab' : secure ? 'Secure connection' : props.certAccepted ? "Not secure: you accepted this site's certificate" : insecure ? 'Not secure' : ''}>
        <StateIcon size={14} />
      </span>
      {isPrivate && torOn && <TorBadge />}
      <input
        ref={ref}
        value={text}
        spellCheck={false}
        placeholder={`Search ${SEARCH_ENGINES[engine].name} or type an address`}
        aria-label="Address and search bar"
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          setFocused(true)
          setText(url)
          requestAnimationFrame(() => e.target.select())
        }}
        onBlur={() => {
          setFocused(false)
          setEditing(false)
          forget()
        }}
      />
      {zoom !== 1 && (
        <button className="omnibox-chip" onClick={onResetZoom} title="Reset zoom (Ctrl+0)">
          {Math.round(zoom * 100)}%
        </button>
      )}
      {canBookmark && (
        <button
          className={`omnibox-star${bookmarked ? ' on' : ''}`}
          onClick={onToggleBookmark}
          title={bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)'}
          aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
        >
          <Star size={15} />
        </button>
      )}

      {focused && rows.length > 0 && (
        <div className="omnibox-dropdown" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {rows.map((r, i) => (
            <div
              key={r.kind + r.url}
              role="option"
              aria-selected={i === sel}
              className={`omnibox-row${i === sel ? ' selected' : ''}`}
              onMouseMove={() => setSel(i)}
              onClick={() => go(r.url)}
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
      )}
    </div>
  )
})
