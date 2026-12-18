import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'

/**
 * Change icon (option A: picker dialog), for folders and shortcuts. Shows every icon inside a file (Windows' own
 * shell32.dll and imageres.dll, or any .ico, .exe or .dll), and "Use default" puts the usual icon back.
 */

const SYS = 'C:\\Windows\\System32'
const SOURCES = [
  { name: 'Windows icons', file: `${SYS}\\imageres.dll` },
  { name: 'Classic icons', file: `${SYS}\\shell32.dll` },
  { name: 'More', file: `${SYS}\\DDORes.dll` }
]

/** "C:\x.dll,-3" → file and index (a negative index is a resource id: shown as the first icon). */
function splitLocation(loc: string): { file: string; index: number } {
  const m = /^(.*?),\s*(-?\d+)$/.exec(loc.trim())
  const file = (m ? m[1] : loc).trim().replace(/^"|"$/g, '')
  return { file: file.replace(/%systemroot%/i, 'C:\\Windows').replace(/%windir%/i, 'C:\\Windows'), index: m ? Math.max(0, Number(m[2])) : 0 }
}

export function ChangeIconDialog({ path, onClose, onDone }: { path: string; onClose(): void; onDone(message: string, error?: boolean): void }) {
  const [file, setFile] = useState(SOURCES[0].file)
  const [icons, setIcons] = useState<(string | null)[] | null>(null)
  const [pick, setPick] = useState<number | null>(null)
  const [kind, setKind] = useState<'folder' | 'shortcut' | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const name = path.split(/[\\/]/).pop()

  // Start where the item's icon is now.
  useEffect(() => {
    void window.facet.vexa.iconInfo(path).then((i) => {
      setKind(i.kind)
      if (i.current) {
        const { file: f, index } = splitLocation(i.current)
        setFile(f)
        setPick(index)
      }
    })
  }, [path])

  useEffect(() => {
    let live = true
    setIcons(null)
    void window.facet.vexa.iconsInFile(file).then((list) => live && setIcons(list))
    return () => {
      live = false
    }
  }, [file])

  const browse = async (): Promise<void> => {
    const [f] = await window.facet.fs.pick({ filters: [{ name: 'Icons', extensions: ['ico', 'exe', 'dll', 'icl', 'cpl'] }] })
    if (f) {
      setFile(f)
      setPick(0)
    }
  }

  const apply = async (location: string | null): Promise<void> => {
    setBusy(true)
    const r = await window.facet.vexa.setIcon(path, location)
    setBusy(false)
    if (!r.ok) return onDone(r.error, true)
    onDone(location ? `Changed the icon of “${name}”` : `“${name}” has its usual icon again`)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal icon-modal" role="dialog" aria-label="Change icon" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h3>Change the icon of “{name}”</h3>
        {kind === null ? (
          <p className="setting-hint">Only folders and shortcuts can have their own icon.</p>
        ) : (
          <>
            <div className="icon-sources">
              {SOURCES.map((s) => (
                <button key={s.file} className={`icon-source${file.toLowerCase() === s.file.toLowerCase() ? ' active' : ''}`} onClick={() => setFile(s.file)}>
                  {s.name}
                </button>
              ))}
            </div>
            <div className="icon-file">
              <input value={file} onChange={(e) => setFile(e.target.value)} spellCheck={false} aria-label="Icon file" />
              <button className="btn" onClick={() => void browse()}>
                <FolderOpen size={14} /> Browse…
              </button>
            </div>
            <div className="icon-grid" role="listbox" aria-label="Icons">
              {icons === null ? (
                <p className="icon-empty">Reading icons…</p>
              ) : !icons.length ? (
                <p className="icon-empty">No icons in this file.</p>
              ) : (
                icons.map((src, i) =>
                  src ? (
                    <button
                      key={i}
                      role="option"
                      aria-selected={pick === i}
                      className={`icon-cell${pick === i ? ' picked' : ''}`}
                      onClick={() => setPick(i)}
                      onDoubleClick={() => void apply(`${file},${i}`)}
                      title={`Icon ${i}`}
                    >
                      <img src={src} width={32} height={32} alt="" draggable={false} />
                    </button>
                  ) : null
                )
              )}
            </div>
          </>
        )}
        <div className="modal-actions">
          {kind && (
            <button className="btn" disabled={busy} onClick={() => void apply(null)}>
              Use default
            </button>
          )}
          <span className="modal-actions-gap" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          {kind && (
            <button className="btn primary" disabled={busy || pick === null || !icons?.[pick]} onClick={() => void apply(`${file},${pick}`)}>
              {busy ? 'Changing…' : 'Change icon'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
