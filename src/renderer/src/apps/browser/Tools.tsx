import { useEffect, useState } from 'react'
import { BookOpen, FileDown, Import, Languages, MoreHorizontal, PictureInPicture2, Printer, Puzzle } from 'lucide-react'
import { translateUrl, type ExtensionInfo, type PageTool } from '@shared/browser'
import { useStore } from '../../store'
import { PopoverButton } from './Popovers'

/** The installed extensions, kept up to date. */
export function useExtensions(): ExtensionInfo[] {
  const [list, setList] = useState<ExtensionInfo[]>([])
  useEffect(() => {
    let live = true
    const read = (): void => void window.facet.browser.extensions().then((v) => live && setList(v))
    read()
    const off = window.facet.browser.onExtensionsChanged(read)
    return () => {
      live = false
      off()
    }
  }, [])
  return list
}

/** One button for each running extension that has one (Bitwarden's shows how many sign-ins fit the page). */
export function ExtensionButtons() {
  const list = useExtensions().filter((x) => x.running && x.button)
  return (
    <>
      {list.map((x) => (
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
    </>
  )
}

/** Opens Settings at one of its parts. */
export function openSettingsAt(id: string): void {
  useStore.getState().setSettingsOpen(true)
  requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' })))
}

/** The "⋯" menu: what you can do with the page, then extensions and importing. */
export function ToolsButton({ url, wcId, isPrivate, onNote }: { url: string; wcId: number | null; isPrivate: boolean; onNote(text: string): void }) {
  const [open, setOpen] = useState(false)
  const web = wcId !== null && /^(https?|file):/.test(url)
  const translated = translateUrl(url, navigator.language)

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
      {row(BookOpen, 'Reader view', () => tool('reader'), web, 'Only the article')}
      {row(PictureInPicture2, 'Picture-in-picture', () => tool('pip'), web, 'The video stays on top')}
      {row(
        Languages,
        'Translate',
        () => {
          setOpen(false)
          useStore.getState().openTab({ url: translated })
        },
        web && translated !== '',
        'Google gets this address and its text'
      )}
      {!isPrivate && (
        <div className="popover-more">
          {row(Puzzle, 'Extensions', () => (setOpen(false), openSettingsAt('settings-extensions')), true)}
          {row(Import, 'Import from Chrome or Edge', () => (setOpen(false), openSettingsAt('settings-import')), true)}
        </div>
      )}
    </PopoverButton>
  )
}
