import { forwardRef, useEffect, useState } from 'react'
import { Lock, Search, Star, TriangleAlert, VenetianMask } from 'lucide-react'
import { SEARCH_ENGINES, type Route, type SearchEngineId } from '@shared/browser'
import { useStore } from '../../store'
import { SuggestionList, pretty, useSuggestions } from './suggestions'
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

export const Omnibox = forwardRef<HTMLInputElement, Props>(function Omnibox(props, ref) {
  const { url, isPrivate, engine, bookmarked, canBookmark, zoom, onNavigate, onToggleBookmark, onResetZoom } = props
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  const { rows, sel, setSel, ask, forget, move, resolve, site } = useSuggestions(engine, props.route)

  useEffect(() => {
    if (!focused) setText(pretty(url))
  }, [url, focused])

  const change = (value: string): void => {
    setText(ask(value))
  }

  const go = (target: string): void => {
    if (!target) return
    forget()
    ;(document.activeElement as HTMLElement | null)?.blur()
    onNavigate(target)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (!(e.key === 'Tab' && e.shiftKey) && move(e.key, text, setText)) return e.preventDefault()
    if (e.key === 'Enter') go(resolve(text, rows[sel], setText))
    else if (e.key === 'Escape') {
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
      {site && <span className="site-chip">{site.name}</span>}
      <input
        ref={ref}
        value={text}
        spellCheck={false}
        placeholder={site ? `Search in ${site.name}` : `Search ${SEARCH_ENGINES[engine].name} or type an address`}
        aria-label="Address and search bar"
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          setFocused(true)
          setText(url)
          // A frame later the address is in the box. On a slow PC you may have typed by then: that must stay.
          const box = e.target
          requestAnimationFrame(() => box.value === url && box.select())
        }}
        onBlur={() => {
          setFocused(false)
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

      {focused && <SuggestionList id="omnibox-list" rows={rows} sel={sel} onSelect={setSel} onPick={(r) => go(resolve(text, r, setText))} />}
    </div>
  )
})
