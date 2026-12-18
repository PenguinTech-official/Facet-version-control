import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Folder } from 'lucide-react'
import { KIND_COLOR, KIND_ICON, kindOf } from './fileTypes'
import { frequentFolders, useSavedVersion } from './saved'

/**
 * On Home (option A): files opened lately (Windows' Recent list) and the folders opened most, above the folder's
 * own files. It folds away, and stays folded.
 */

const FOLDED = 'facet.vexa.homeStripFolded'
const ago = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
function when(ms: number): string {
  const min = Math.round((ms - Date.now()) / 60_000)
  if (min > -60) return ago.format(min, 'minute')
  if (min > -60 * 24) return ago.format(Math.round(min / 60), 'hour')
  return ago.format(Math.round(min / (60 * 24)), 'day')
}

interface Props {
  /** Folders not to list as frequent (the sidebar's own places). */
  skip: string[]
  onOpenFile(path: string): void
  onOpenFolder(path: string): void
  onMenu(e: React.MouseEvent, path: string, isDir: boolean): void
  thumb(path: string, fallback: React.ReactNode): React.ReactNode
}

export function HomeStrip({ skip, onOpenFile, onOpenFolder, onMenu, thumb }: Props) {
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED) === '1')
  const [recent, setRecent] = useState<{ path: string; name: string; when: number }[] | null>(null)
  useSavedVersion()
  const frequent = frequentFolders(8, skip)

  useEffect(() => {
    if (folded) return
    let live = true
    const get = (): void => void window.facet.vexa.recentFiles(12).then((r) => live && setRecent(r))
    get()
    window.addEventListener('focus', get)
    return () => {
      live = false
      window.removeEventListener('focus', get)
    }
  }, [folded])

  const fold = (): void => {
    localStorage.setItem(FOLDED, folded ? '0' : '1')
    setFolded(!folded)
  }

  return (
    <section className={`home-strip${folded ? ' folded' : ''}`} aria-label="Recent">
      <button className="home-strip-head" onClick={fold} aria-expanded={!folded}>
        {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />} Recent files{frequent.length ? ' and frequent folders' : ''}
      </button>
      {!folded && (
        <>
          <div className="home-recent" role="list">
            {recent === null ? (
              <span className="home-empty">…</span>
            ) : recent.length === 0 ? (
              <span className="home-empty">Files you open show up here.</span>
            ) : (
              recent.map((r) => {
                const ext = (r.name.split('.').pop() ?? '').toLowerCase()
                const kind = kindOf({ isDir: false, ext })
                const Icon = KIND_ICON[kind]
                const icon = <Icon size={30} color={KIND_COLOR[kind]} strokeWidth={1.4} />
                return (
                  <button key={r.path} className="home-card" role="listitem" title={r.path} onClick={() => onOpenFile(r.path)} onContextMenu={(e) => onMenu(e, r.path, false)}>
                    <span className="home-card-thumb">{kind === 'image' || kind === 'video' ? thumb(r.path, icon) : icon}</span>
                    <span className="home-card-name">{r.name}</span>
                    <span className="home-card-when">{when(r.when)}</span>
                  </button>
                )
              })
            )}
          </div>
          {frequent.length > 0 && (
            <div className="home-frequent" role="list">
              {frequent.map((p) => (
                <button key={p} className="home-folder" role="listitem" title={p} onClick={() => onOpenFolder(p)} onContextMenu={(e) => onMenu(e, p, true)}>
                  <Folder size={15} color={KIND_COLOR.folder} /> {p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
