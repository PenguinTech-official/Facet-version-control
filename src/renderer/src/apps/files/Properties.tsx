import { useEffect, useState } from 'react'
import { Copy, Loader2 } from 'lucide-react'
import { formatSize, type Properties as Props } from '@shared/fs'
import { KIND_COLOR, KIND_ICON, kindOf, typeLabel, HardDrive } from './fileTypes'

/**
 * Vexa's Properties (Alt+Enter): type, place, size and size on disk (a folder's measured), what a folder holds,
 * dates, read-only and hidden. "Windows properties…" opens the system sheet for Security and the other tabs.
 */

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' })
const bytes = (n: number): string => `${formatSize(n)}${n >= 1024 ? ` (${n.toLocaleString()} bytes)` : ''}`
const plural = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

type Algo = 'sha256' | 'sha1' | 'md5'

/** A file's checksum, worked out on request; paste one in to compare. */
function Checksum({ path }: { path: string }) {
  const [algo, setAlgo] = useState<Algo>('sha256')
  const [sum, setSum] = useState<string | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [compare, setCompare] = useState('')
  useEffect(() => setSum(undefined), [path, algo])
  const go = async (): Promise<void> => {
    setBusy(true)
    const r = await window.facet.vexa.checksum(path, algo)
    setBusy(false)
    setSum(r)
  }
  const want = compare.trim().toLowerCase()
  return (
    <dd className="props-sum">
      <div className="props-sum-row">
        <select value={algo} onChange={(e) => setAlgo(e.target.value as Algo)} aria-label="Checksum kind">
          <option value="sha256">SHA-256</option>
          <option value="sha1">SHA-1</option>
          <option value="md5">MD5</option>
        </select>
        {sum ? (
          <>
            <code title={sum}>{sum}</code>
            <button className="tool-btn" onClick={() => void navigator.clipboard.writeText(sum)} aria-label="Copy" title="Copy">
              <Copy size={13} />
            </button>
          </>
        ) : (
          <button className="btn" disabled={busy} onClick={() => void go()}>
            {busy ? 'Working…' : sum === null ? "Couldn't read it · try again" : 'Calculate'}
          </button>
        )}
      </div>
      {sum && (
        <input
          className={`props-sum-compare${want ? (want === sum ? ' match' : ' nomatch') : ''}`}
          value={compare}
          onChange={(e) => setCompare(e.target.value)}
          placeholder="Paste a checksum to compare"
          spellCheck={false}
        />
      )}
      {sum && want && <span className={want === sum ? 'props-sum-ok' : 'props-sum-bad'}>{want === sum ? 'Matches' : "Doesn't match"}</span>}
    </dd>
  )
}

export function PropertiesDialog({ paths, onClose, onError }: { paths: string[]; onClose(): void; onError(message: string): void }) {
  const [list, setList] = useState<Props[] | null>(null)
  const [readOnly, setReadOnly] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    void Promise.all(paths.slice(0, 500).map((p) => window.facet.fs.properties(p))).then((r) => {
      if (!live) return
      const found = r.filter((x): x is Props => !!x)
      if (!found.length) {
        onError("Couldn't read the item's properties.")
        return onClose()
      }
      setList(found)
      setReadOnly(found.every((x) => x.readOnly))
      setHidden(found.every((x) => x.hidden))
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths])

  const one = list?.length === 1 ? list[0] : null
  const changed = !!list && (readOnly !== list.every((x) => x.readOnly) || hidden !== list.every((x) => x.hidden))

  const apply = async (): Promise<void> => {
    if (!list || !changed) return onClose()
    setSaving(true)
    const change = { readOnly: readOnly !== list.every((x) => x.readOnly) ? readOnly : undefined, hidden: hidden !== list.every((x) => x.hidden) ? hidden : undefined }
    for (const p of list) {
      const r = await window.facet.fs.setAttributes(p.path, change)
      if (!r.ok) {
        onError(r.error)
        break
      }
    }
    onClose()
  }

  const entry = one ? { name: one.name, path: one.path, isDir: one.isDir, size: one.size, modified: one.modified, created: one.created, ext: one.isDir ? '' : (one.name.split('.').pop() ?? '').toLowerCase(), hidden: false, isLink: false } : null
  const Icon = one?.drive ? HardDrive : entry ? KIND_ICON[kindOf(entry)] : null
  const folders = list?.filter((x) => x.isDir).length ?? 0
  const sum = (k: 'size' | 'sizeOnDisk' | 'files' | 'folders'): number => list?.reduce((n, x) => n + x[k], 0) ?? 0

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal props-dialog"
        role="dialog"
        aria-label="Properties"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onSubmit={(e) => {
          e.preventDefault()
          void apply()
        }}
      >
        <div className="props-head">
          {Icon ? <Icon size={30} style={{ color: one?.drive ? undefined : KIND_COLOR[kindOf(entry!)] }} /> : null}
          <h3>{one ? one.name : list ? `${list.length.toLocaleString()} items` : 'Properties'}</h3>
        </div>
        {!list ? (
          <p className="setting-hint props-loading">
            <Loader2 size={14} className="spin" /> Measuring…
          </p>
        ) : (
          <dl className="props-grid">
            {one && (
              <>
                <dt>Type</dt>
                <dd>{one.drive ? (one.drive.remote ? 'Network drive' : 'Drive') : entry && typeLabel(entry)}</dd>
                <dt>Location</dt>
                <dd className="props-path" title={one.path}>
                  {one.drive ? (one.drive.remote ?? one.path) : one.path.slice(0, one.path.length - one.name.length).replace(/[\\/]$/, '') || one.path}
                </dd>
                {one.target && (
                  <>
                    <dt>Points to</dt>
                    <dd className="props-path" title={one.target}>
                      {one.target}
                    </dd>
                  </>
                )}
              </>
            )}
            {!one && (
              <>
                <dt>Selected</dt>
                <dd>
                  {plural(list.length - folders, 'file')}, {plural(folders, 'folder')}
                </dd>
              </>
            )}
            {one?.drive ? (
              <>
                <dt>Used</dt>
                <dd>{bytes(one.drive.total - one.drive.free)}</dd>
                <dt>Free</dt>
                <dd>{bytes(one.drive.free)}</dd>
                <dt>Capacity</dt>
                <dd>
                  {bytes(one.drive.total)}
                  <span className="meter props-meter">
                    <span style={{ width: `${one.drive.total ? ((one.drive.total - one.drive.free) / one.drive.total) * 100 : 0}%` }} />
                  </span>
                </dd>
              </>
            ) : (
              <>
                <dt>Size</dt>
                <dd>
                  {bytes(sum('size'))}
                  {list.some((x) => x.partial) && ' or more'}
                </dd>
                <dt>Size on disk</dt>
                <dd>{bytes(sum('sizeOnDisk'))}</dd>
                {(folders > 0) && (
                  <>
                    <dt>Contains</dt>
                    <dd>
                      {plural(sum('files'), 'file')}, {plural(sum('folders'), 'folder')}
                    </dd>
                  </>
                )}
              </>
            )}
            {one && !one.drive && (
              <>
                <dt>Created</dt>
                <dd>{one.created ? when.format(one.created) : '—'}</dd>
                <dt>Modified</dt>
                <dd>{one.modified ? when.format(one.modified) : '—'}</dd>
                <dt>Opened</dt>
                <dd>{one.accessed ? when.format(one.accessed) : '—'}</dd>
              </>
            )}
            {!one?.drive && (
              <>
                <dt>Attributes</dt>
                <dd className="props-attrs">
                  <label>
                    <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> Read-only
                  </label>
                  <label>
                    <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hidden
                  </label>
                </dd>
              </>
            )}
            {one && !one.isDir && !one.drive && (
              <>
                <dt>Checksum</dt>
                <Checksum path={one.path} />
              </>
            )}
          </dl>
        )}
        <div className="modal-actions">
          {one && (
            <button type="button" className="btn props-windows" onClick={() => window.facet.fs.shellDialog('properties', one.path)} title="Security, details, previous versions and sharing">
              Windows properties…
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!list || saving}>
            {changed ? 'Apply' : 'OK'}
          </button>
        </div>
      </form>
    </div>
  )
}
