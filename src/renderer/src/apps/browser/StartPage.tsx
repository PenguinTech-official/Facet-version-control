import { useEffect, useRef, useState } from 'react'
import { Globe, Search, ShieldCheck, VenetianMask } from 'lucide-react'
import { SEARCH_ENGINES, type HistoryEntry, type Route, type SearchEngineId } from '@shared/browser'
import { AppIcon } from '../../components/AppIcon'
import { useBookmarks } from './pageEvents'
import { SuggestionList, useSuggestions } from './suggestions'

interface Props {
  isPrivate: boolean
  route: Route
  engine: SearchEngineId
  active: boolean
  onNavigate(url: string): void
}

function Tile({ url, title, favicon, onOpen }: { url: string; title: string; favicon?: string; onOpen(url: string): void }) {
  let host = url
  try {
    host = new URL(url).hostname.replace(/^www\./, '')
  } catch {
    /* keep url */
  }
  return (
    <button className="site-tile" onClick={() => onOpen(url)} title={url}>
      <span className="site-tile-icon">{favicon ? <img src={favicon} alt="" width={22} height={22} /> : <Globe size={20} />}</span>
      <span className="site-tile-title">{title || host}</span>
    </button>
  )
}

/** What a new browser tab shows: a search box, most visited sites and bookmarks. */
export function StartPage({ isPrivate, route, engine, active, onNavigate }: Props) {
  const [text, setText] = useState('')
  const [top, setTop] = useState<HistoryEntry[]>([])
  const bookmarks = useBookmarks((s) => s.bookmarks)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!isPrivate) window.facet.browser.topSites().then(setTop)
  }, [isPrivate])

  useEffect(() => {
    if (active) requestAnimationFrame(() => inputRef.current?.focus())
  }, [active])

  const { rows, sel, setSel, ask, forget, move, resolve, site } = useSuggestions(engine, route)
  const go = (url: string): void => {
    if (!url) return
    forget()
    onNavigate(url)
  }

  return (
    <div className={`start${isPrivate ? ' private' : ''}`}>
      <div className="start-hero">
        {isPrivate ? (
          <span className="start-private-icon">
            <VenetianMask size={40} />
          </span>
        ) : (
          <AppIcon app="browser" size={56} />
        )}
        <div className="start-search">
          <Search size={18} />
          {site && <span className="site-chip">{site.name}</span>}
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => {
              setText(ask(e.target.value))
            }}
            onKeyDown={(e) => {
              if (!(e.key === 'Tab' && e.shiftKey) && move(e.key, text, setText)) e.preventDefault()
              else if (e.key === 'Enter') go(resolve(text, rows[sel], setText))
              else if (e.key === 'Escape') forget()
            }}
            onBlur={forget}
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="start-list"
            aria-activedescendant={rows.length > 0 ? `start-list-${sel}` : undefined}
            placeholder={site ? `Search in ${site.name}` : `Search ${SEARCH_ENGINES[engine].name} or type an address`}
            aria-label="Search or type an address"
            spellCheck={false}
          />
          <SuggestionList id="start-list" rows={rows} sel={sel} onSelect={setSel} onPick={(r) => go(resolve(text, r, setText))} />
        </div>
      </div>

      {isPrivate ? (
        <div className="start-private-note">
          <h2>You're in a private tab</h2>
          <p>
            Pages you visit aren't saved to history, and cookies and site data are deleted when you close your last private tab.
            Downloads and bookmarks you make are kept.
          </p>
          <p>
            Private browsing doesn't hide you from the websites you visit, your employer or school, or your internet provider. For that,
            use a VPN (coming in a later phase).
          </p>
        </div>
      ) : (
        <>
          {top.length > 0 && (
            <section className="start-section">
              <h3>Most visited</h3>
              <div className="site-grid">
                {top.map((h) => (
                  <Tile key={h.url} url={h.url} title={h.title} favicon={h.favicon} onOpen={onNavigate} />
                ))}
              </div>
            </section>
          )}
          {bookmarks.length > 0 && (
            <section className="start-section">
              <h3>Bookmarks</h3>
              <div className="site-grid">
                {bookmarks.slice(0, 16).map((b) => (
                  <Tile key={b.url} url={b.url} title={b.title} favicon={b.favicon} onOpen={onNavigate} />
                ))}
              </div>
            </section>
          )}
          {top.length === 0 && bookmarks.length === 0 && (
            <p className="start-empty">
              <ShieldCheck size={15} /> Ads and trackers are blocked. Sites you visit often will show up here.
            </p>
          )}
        </>
      )}
    </div>
  )
}
