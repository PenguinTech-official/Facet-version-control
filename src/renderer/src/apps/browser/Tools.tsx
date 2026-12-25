import { useEffect, useRef, useState } from 'react'
import { BookOpen, Camera, FileDown, Import, Languages, Moon, MoreHorizontal, PictureInPicture2, Pin, PinOff, Printer, Puzzle, Sun } from 'lucide-react'
import { BITWARDEN_STORE_ID, canTranslate, darkFor, siteHost, type ExtensionInfo, type PageTool } from '@shared/browser'
import { useStore } from '../../store'
import { PopoverButton } from './Popovers'
import { useExtensions } from './useExtensions'

/** On an extension's page in the Chrome Web Store: adds it to Auralis. */
export function StoreBar({ id }: { id: string }) {
  const list = useExtensions()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setError(''), [id])
  const have = list.find((x) => x.store === id || (id === BITWARDEN_STORE_ID && x.key === 'bitwarden'))
  return (
    <div className="permission-bar" role="status">
      <span>{error || (have ? `${have.name} is in Auralis.` : 'Auralis can use many Chrome extensions, though not all of them.')}</span>
      {have ? (
        <button className="btn" onClick={() => openSettingsAt('settings-extensions')}>
          Your extensions
        </button>
      ) : (
        <button
          className="btn primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setError('')
            // Bitwarden comes from its makers, not from the store.
            setError(await window.facet.browser.extensionAdd(id === BITWARDEN_STORE_ID ? 'bitwarden' : `store:${id}`))
            setBusy(false)
          }}
        >
          {busy ? 'Adding…' : 'Add to Auralis'}
        </button>
      )}
    </div>
  )
}

/** One button for each running extension that has one (Bitwarden's shows how many sign-ins fit the page). */
export function ExtensionButtons() {
  const list = useExtensions().filter((x) => x.running && x.button)
  if (!list.length) return null
  return (
    <>
      {list.filter((x) => x.pinned).map((x) => (
        <button
          key={x.key}
          className="tool-btn extension-btn"
          title={x.name}
          aria-label={x.badge ? `${x.name}: ${x.badge}` : x.name}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            window.facet.browser.extensionClick(x.id, { x: r.left, y: r.top, width: r.width })
          }}
        >
          {x.icon ? <img src={x.icon} alt="" width={18} height={18} /> : <Puzzle size={16} />}
          {x.badge && <span className="tool-badge">{x.badge}</span>}
        </button>
      ))}
      <ExtensionsMenu list={list} />
    </>
  )
}

/** All extensions with a button: opens them, and chooses which stay on the address bar. */
function ExtensionsMenu({ list }: { list: ExtensionInfo[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  return (
    <PopoverButton open={open} setOpen={setOpen} label="Extensions" className="extensions" icon={<Puzzle size={16} />}>
      <div className="popover-head">
        <div className="popover-title">Extensions</div>
        <div className="setting-hint">Pinned ones stay on the address bar.</div>
      </div>
      <div ref={ref}>
        {list.map((x) => (
          <div key={x.key} className="extension-row">
            <button
              className="popover-row"
              onClick={() => {
                const r = ref.current?.closest('.popover-anchor')?.querySelector('button')?.getBoundingClientRect()
                setOpen(false)
                if (r) window.facet.browser.extensionClick(x.id, { x: r.left, y: r.top, width: r.width })
              }}
            >
              {x.icon ? <img src={x.icon} alt="" width={16} height={16} /> : <Puzzle size={15} />}
              <span className="extension-name">{x.name}</span>
            </button>
            <button
              className={`icon-btn small${x.pinned ? ' pressed' : ''}`}
              title={x.pinned ? 'Take off the address bar' : 'Keep on the address bar'}
              aria-label={`${x.pinned ? 'Unpin' : 'Pin'} ${x.name}`}
              aria-pressed={x.pinned}
              onClick={() => void window.facet.browser.extensionPin(x.key, !x.pinned)}
            >
              {x.pinned ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
          </div>
        ))}
      </div>
      <div className="popover-more">
        <button className="popover-row" onClick={() => (setOpen(false), openSettingsAt('settings-extensions'))}>
          <span>Manage extensions</span>
        </button>
      </div>
    </PopoverButton>
  )
}

/** Opens Settings at one of its parts. */
export function openSettingsAt(id: string): void {
  useStore.getState().setSettingsOpen(true)
  requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' })))
}

/** The "⋯" menu: what you can do with the page, then extensions and importing. */
export function ToolsButton({
  url,
  wcId,
  isPrivate,
  translated,
  onTranslate,
  onScreenshot,
  onNote
}: {
  url: string
  wcId: number | null
  isPrivate: boolean
  translated: boolean
  onTranslate(on: boolean): void
  onScreenshot(): void
  onNote(text: string): void
}) {
  const [open, setOpen] = useState(false)
  const web = wcId !== null && /^(https?|file):/.test(url)
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const host = /^https?:/.test(url) ? siteHost(url) : ''
  const dark = darkFor(url, settings)

  const tool = (t: PageTool): void => {
    setOpen(false)
    if (wcId !== null) void window.facet.browser.pageTool(wcId, t).then((why) => why && onNote(why))
  }
  const row = (Icon: typeof Printer, label: string, run: () => void, enabled: boolean, extra?: string) => (
    <button className="popover-row" disabled={!enabled} onClick={run}>
      <Icon size={15} />
      <span className="popover-row-text">
        <span>{label}</span>
        {extra && <span className="setting-hint">{extra}</span>}
      </span>
    </button>
  )

  return (
    <PopoverButton open={open} setOpen={setOpen} label="Page tools" className="tools" icon={<MoreHorizontal size={17} />}>
      {row(Printer, 'Print', () => tool('print'), web, 'Ctrl P')}
      {row(FileDown, 'Save as PDF', () => tool('pdf'), web)}
      {row(Camera, 'Screenshot', () => (setOpen(false), onScreenshot()), web, 'Ctrl Shift S')}
      {row(BookOpen, 'Reader view', () => tool('reader'), web, 'Only the article')}
      {row(PictureInPicture2, 'Picture-in-picture', () => tool('pip'), web, 'The video stays on top')}
      {row(
        Languages,
        translated ? 'Show the original' : 'Translate',
        () => {
          setOpen(false)
          onTranslate(!translated)
        },
        web && canTranslate(url),
        translated ? undefined : "Google gets this page's text"
      )}
      {row(settings.forceDark ? Sun : Moon, settings.forceDark ? 'Stop forcing dark mode' : 'Force dark mode', () => (setOpen(false), update({ forceDark: !settings.forceDark })), true, settings.forceDark ? 'On for all websites' : 'For all websites')}
      {settings.forceDark &&
        host &&
        row(dark ? Sun : Moon, dark ? `Leave ${host} as it is` : `Make ${host} dark too`, () => (setOpen(false), update({ darkExcept: dark ? [...settings.darkExcept, host] : settings.darkExcept.filter((h) => h !== host) })), true)}
      {!isPrivate && (
        <div className="popover-more">
          {row(Puzzle, 'Extensions', () => (setOpen(false), openSettingsAt('settings-extensions')), true)}
          {row(Import, 'Import from Chrome or Edge', () => (setOpen(false), openSettingsAt('settings-import')), true)}
        </div>
      )}
    </PopoverButton>
  )
}
