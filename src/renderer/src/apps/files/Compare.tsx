import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Columns2, Folder, RotateCw, X } from 'lucide-react'
import { formatSize } from '@shared/fs'
import type { ClashChoice, CompareResult, CompareRow } from '@shared/vexa'
import { KIND_COLOR, KIND_ICON, kindOf } from './fileTypes'
import { EscapeCloses } from './RecycleBin'

/**
 * Two folders side by side (option A): every item matched by its path inside them, with which side is newer or
 * missing. Copy the ticked items either way, or mirror one side onto the other.
 */

const BS = '\\'
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })
const nameOf = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
const dirOf = (rel: string): string => (rel.includes(BS) ? rel.slice(0, rel.lastIndexOf(BS)) : '')

const STATUS: Record<CompareRow['status'], { label: string; cls: string }> = {
  same: { label: 'Same', cls: 'same' },
  'newer-left': { label: 'Newer on the left', cls: 'left' },
  'newer-right': { label: 'Newer on the right', cls: 'right' },
  'only-left': { label: 'Only on the left', cls: 'left' },
  'only-right': { label: 'Only on the right', cls: 'right' },
  differ: { label: 'Different', cls: 'differ' }
}

interface Props {
  left: string
  right: string
  onClose(): void
  onOpen(path: string): void
  say(message: string, error?: boolean): void
}

export function Compare({ left, right, onClose, onOpen, say }: Props) {
  const [result, setResult] = useState<CompareResult | null>(null)
  const [n, setN] = useState(0)
  const [showSame, setShowSame] = useState(false)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [mirrorAsk, setMirrorAsk] = useState<0 | 1 | null>(null)

  useEffect(() => {
    let live = true
    setResult(null)
    void window.facet.vexa.compare(left, right).then((r) => live && setResult(r))
    return () => {
      live = false
    }
  }, [left, right, n])

  const rows = useMemo(() => (result?.rows ?? []).filter((r) => showSame || r.status !== 'same'), [result, showSame])
  const counts = useMemo(() => {
    const c = { same: 0, left: 0, right: 0, differ: 0 }
    for (const r of result?.rows ?? []) {
      if (r.status === 'same') c.same++
      else if (r.status === 'differ') c.differ++
      else if (r.status.endsWith('left')) c.left++
      else c.right++
    }
    return c
  }, [result])

  const toggle = (rel: string): void =>
    setTicked((t) => {
      const next = new Set(t)
      if (next.has(rel)) next.delete(rel)
      else next.add(rel)
      return next
    })

  /** Copies items from one side to the same place on the other, replacing what's there. */
  const copyAcross = async (list: CompareRow[], toRight: boolean): Promise<boolean> => {
    const from = toRight ? left : right
    const to = toRight ? right : left
    const have = list.filter((r) => (toRight ? r.left : r.right))
    if (!have.length) {
      say(`None of those are on the ${toRight ? 'left' : 'right'}.`, true)
      return false
    }
    // One transfer per folder they go into.
    const byDir = new Map<string, CompareRow[]>()
    for (const r of have) byDir.set(dirOf(r.rel), [...(byDir.get(dirOf(r.rel)) ?? []), r])
    for (const [dir, group] of byDir) {
      const dest = dir ? `${to}${BS}${dir}` : to
      const srcs = group.map((r) => `${from}${BS}${r.rel}`)
      const choices: Record<string, ClashChoice> = Object.fromEntries(srcs.map((s) => [s, 'replace']))
      const res = await window.facet.vexa.transfer(srcs, dest, false, choices)
      if (!res.ok) {
        say(res.error, true)
        return false
      }
    }
    say(`Copied ${have.length === 1 ? '1 item' : `${have.length.toLocaleString()} items`} to the ${toRight ? 'right' : 'left'}`)
    return true
  }

  const run = async (fn: () => Promise<boolean>): Promise<void> => {
    setBusy(true)
    try {
      if (await fn()) {
        setTicked(new Set())
        setN((x) => x + 1)
      }
    } finally {
      setBusy(false)
      setMirrorAsk(null)
    }
  }

  const tickedRows = rows.filter((r) => ticked.has(r.rel))
  /** Mirror: make the other side the same as this one; what's only there goes to the Recycle Bin. */
  const mirror = (toRight: boolean): Promise<boolean> =>
    (async () => {
      const all = result?.rows ?? []
      const copy = all.filter((r) => r.status !== 'same' && (toRight ? r.left : r.right))
      const extra = all.filter((r) => r.status === (toRight ? 'only-right' : 'only-left')).map((r) => `${toRight ? right : left}${BS}${r.rel}`)
      if (copy.length && !(await copyAcross(copy, toRight))) return false
      if (extra.length) {
        const res = await window.facet.fs.trash(extra)
        if (!res.ok) {
          say(res.error, true)
          return false
        }
      }
      say(`Mirrored: ${copy.length.toLocaleString()} copied, ${extra.length.toLocaleString()} recycled`)
      return true
    })()
  const extraCount = (toRight: boolean): number => (result?.rows ?? []).filter((r) => r.status === (toRight ? 'only-right' : 'only-left')).length

  const side = (r: CompareRow, s: 'left' | 'right') => {
    const x = r[s]
    if (!x) return <span className="cmp-cell missing">—</span>
    return (
      <span className="cmp-cell" title={dateFmt.format(x.modified)}>
        {r.isDir ? 'Folder' : formatSize(x.size)} · {dateFmt.format(x.modified)}
      </span>
    )
  }

  return (
    <div className="usage" role="dialog" aria-label="Compare folders">
      <EscapeCloses onClose={onClose} />
      <div className="usage-bar">
        <Columns2 size={16} className="usage-icon" />
        <div className="usage-crumbs">
          <span className="usage-crumb" title={left}>
            {nameOf(left)}
          </span>
          <span className="dim">↔</span>
          <span className="usage-crumb" title={right}>
            {nameOf(right)}
          </span>
        </div>
        <span className="usage-total">{result ? `${counts.left} → · ${counts.right} ← · ${counts.differ} ≠ · ${counts.same} =` : ''}</span>
        <button className="tool-btn" onClick={() => setN((x) => x + 1)} aria-label="Compare again" title="Compare again" disabled={busy}>
          <RotateCw size={15} />
        </button>
        <button className="tool-btn" onClick={onClose} aria-label="Close (Esc)" title="Close (Esc)">
          <X size={16} />
        </button>
      </div>
      <div className="cmp-actions">
        <label className="cmp-same">
          <input type="checkbox" checked={showSame} onChange={(e) => setShowSame(e.target.checked)} /> Show items that are the same
        </label>
        <span className="spacer" />
        <button className="btn" disabled={busy || !tickedRows.length} onClick={() => void run(() => copyAcross(tickedRows, false))} title="Copy the ticked items from the right to the left">
          <ArrowLeft size={14} /> Copy
        </button>
        <button className="btn" disabled={busy || !tickedRows.length} onClick={() => void run(() => copyAcross(tickedRows, true))} title="Copy the ticked items from the left to the right">
          Copy <ArrowRight size={14} />
        </button>
        {mirrorAsk === null ? (
          <>
            <button className="btn" disabled={busy || !result} onClick={() => setMirrorAsk(0)} title="Make the left the same as the right">
              <ArrowLeft size={14} /> Mirror
            </button>
            <button className="btn" disabled={busy || !result} onClick={() => setMirrorAsk(1)} title="Make the right the same as the left">
              Mirror <ArrowRight size={14} />
            </button>
          </>
        ) : (
          <span className="cmp-confirm">
            Make the {mirrorAsk ? 'right' : 'left'} the same as the {mirrorAsk ? 'left' : 'right'}?{' '}
            {extraCount(!!mirrorAsk) > 0 && (extraCount(!!mirrorAsk) === 1 ? "1 item only there goes to the Recycle Bin." : `${extraCount(!!mirrorAsk).toLocaleString()} items only there go to the Recycle Bin.`)}
            <button className="btn primary" disabled={busy} onClick={() => void run(() => mirror(!!mirrorAsk))}>
              Mirror
            </button>
            <button className="btn" onClick={() => setMirrorAsk(null)}>
              Cancel
            </button>
          </span>
        )}
      </div>
      <div className="cmp-list" role="table">
        {!result && (
          <div className="usage-scanning">
            <div className="spinner" />
            <div>Comparing…</div>
          </div>
        )}
        {result?.more && <p className="setting-hint dups-note">Very large folders: only the first 100,000 items are listed.</p>}
        {result && !rows.length && <div className="usage-scanning">{result.rows.length ? 'Both folders hold the same files.' : 'Both folders are empty.'}</div>}
        {rows.length > 0 && (
          <div className="cmp-row cmp-head" role="row">
            <input
              type="checkbox"
              aria-label="Tick all"
              checked={ticked.size > 0 && rows.every((r) => ticked.has(r.rel))}
              onChange={(e) => setTicked(e.target.checked ? new Set(rows.map((r) => r.rel)) : new Set())}
            />
            <span>Name</span>
            <span title={left}>{nameOf(left)}</span>
            <span />
            <span title={right}>{nameOf(right)}</span>
          </div>
        )}
        {rows.slice(0, 3000).map((r) => {
          const kind = r.isDir ? 'folder' : kindOf({ isDir: false, ext: (r.rel.split('.').pop() ?? '').toLowerCase() })
          const Icon = r.isDir ? Folder : KIND_ICON[kind]
          const st = STATUS[r.status]
          const where = r.left ? left : right
          return (
            <label key={r.rel} className={`cmp-row${ticked.has(r.rel) ? ' ticked' : ''}`} role="row" onDoubleClick={() => onOpen(`${where}${BS}${dirOf(r.rel)}`.replace(/\\$/, ''))}>
              <input type="checkbox" checked={ticked.has(r.rel)} onChange={() => toggle(r.rel)} />
              <span className="cmp-name" title={r.rel}>
                <Icon size={14} color={KIND_COLOR[kind]} />
                {dirOf(r.rel) && <span className="dim">{dirOf(r.rel)}\</span>}
                {nameOf(r.rel)}
              </span>
              {side(r, 'left')}
              <span className={`cmp-status ${st.cls}`} title={st.label}>
                {r.status === 'same' ? '=' : r.status === 'differ' ? '≠' : st.cls === 'left' ? '→' : '←'}
              </span>
              {side(r, 'right')}
            </label>
          )
        })}
        {rows.length > 3000 && <p className="setting-hint dups-note">{(rows.length - 3000).toLocaleString()} more not shown.</p>}
      </div>
    </div>
  )
}
