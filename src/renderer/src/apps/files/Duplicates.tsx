import { useEffect, useMemo, useState } from 'react'
import { CheckSquare, Copy, FolderOpen, Square, Trash2, X } from 'lucide-react'
import { formatSize } from '@shared/fs'
import type { DuplicateResult, UsageProgress } from '@shared/vexa'
import { KIND_COLOR, KIND_ICON, kindOf } from './fileTypes'

/**
 * "Find duplicates": files with the same contents (same size, then the same bytes) under a folder, the groups that
 * waste the most space first. Tick the copies to remove ("Keep the first of each" does it for you) and send them to
 * the Recycle Bin.
 */

const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '')
const nameOf = (p: string): string => p.split(/[\\/]/).pop() ?? p

export function Duplicates({ root, onClose, onOpen, onTrash }: { root: string; onClose(): void; onOpen(dir: string): void; onTrash(paths: string[]): Promise<boolean> }) {
  const [result, setResult] = useState<DuplicateResult | null>(null)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<UsageProgress | null>(null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [removed, setRemoved] = useState<Set<string>>(new Set())

  useEffect(() => {
    const off = window.facet.vexa.onScanProgress(setProgress)
    void window.facet.vexa.duplicates(root).then((r) => ('error' in r ? setError(r.error) : setResult(r)))
    return () => {
      off()
      window.facet.vexa.cancelScan()
    }
  }, [root])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const groups = useMemo(() => (result?.groups ?? []).map((g) => ({ ...g, paths: g.paths.filter((p) => !removed.has(p)) })).filter((g) => g.paths.length > 1), [result, removed])
  const wasted = groups.reduce((n, g) => n + g.size * (g.paths.length - 1), 0)
  const tickedSize = groups.reduce((n, g) => n + g.paths.filter((p) => ticked.has(p)).length * g.size, 0)

  const toggle = (p: string): void => {
    const next = new Set(ticked)
    if (next.has(p)) next.delete(p)
    else next.add(p)
    setTicked(next)
  }
  // Everything but the first of each group (the shortest path: usually the original).
  const keepFirst = (): void => {
    const next = new Set<string>()
    for (const g of groups) [...g.paths].sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(1).forEach((p) => next.add(p))
    setTicked(next)
  }
  const trash = async (): Promise<void> => {
    const list = [...ticked]
    if (!list.length || !(await onTrash(list))) return
    setRemoved((r) => new Set([...r, ...list]))
    setTicked(new Set())
  }

  return (
    <div className="usage" role="dialog" aria-label="Duplicate files">
      <div className="usage-bar">
        <Copy size={16} className="usage-icon" />
        <div className="usage-crumbs">
          <span className="usage-crumb">Duplicates in {nameOf(root) || root}</span>
        </div>
        <span className="usage-total">
          {result ? (groups.length ? `${groups.length.toLocaleString()} groups · ${formatSize(wasted)} in extra copies` : 'No duplicates found') : ''}
        </span>
        {result ? (
          <>
            <button className="btn" disabled={!groups.length} onClick={keepFirst}>
              <CheckSquare size={14} /> Keep the first of each
            </button>
            <button className="btn danger" disabled={!ticked.size} onClick={() => void trash()}>
              <Trash2 size={14} /> Recycle {ticked.size ? `${ticked.size} (${formatSize(tickedSize)})` : ''}
            </button>
          </>
        ) : (
          !error && (
            <button className="btn" onClick={() => window.facet.vexa.cancelScan()}>
              <Square size={12} /> Stop
            </button>
          )
        )}
        <button className="tool-btn" onClick={onClose} aria-label="Close (Esc)" title="Close (Esc)">
          <X size={16} />
        </button>
      </div>
      <div className="dups">
        {!result && !error && (
          <div className="usage-scanning">
            <div className="spinner" />
            <div>Comparing… {progress ? `${progress.files.toLocaleString()} files` : ''}</div>
            {progress && <div className="usage-current">{progress.current}</div>}
          </div>
        )}
        {error && <div className="usage-scanning">{error}</div>}
        {result?.capped && <p className="setting-hint dups-note">Stopped after {result.files.toLocaleString()} files: pick a smaller folder to check all of it.</p>}
        {groups.map((g) => {
          const ext = (g.paths[0].split('.').pop() ?? '').toLowerCase()
          const kind = kindOf({ isDir: false, ext, size: g.size })
          const Icon = KIND_ICON[kind]
          return (
            <div key={g.paths[0]} className="dup-group">
              <div className="dup-head">
                <Icon size={15} color={KIND_COLOR[kind]} />
                <b>{nameOf(g.paths[0])}</b>
                <span>
                  {g.paths.length} copies · {formatSize(g.size)} each
                </span>
              </div>
              {g.paths.map((p) => (
                <label key={p} className={`dup-row${ticked.has(p) ? ' ticked' : ''}`}>
                  <input type="checkbox" checked={ticked.has(p)} onChange={() => toggle(p)} />
                  <span className="dup-path" title={p}>
                    {dirOf(p)}
                    <span className="dup-sep">\</span>
                    {nameOf(p)}
                  </span>
                  <button
                    className="tool-btn"
                    onClick={(e) => {
                      e.preventDefault()
                      onOpen(dirOf(p))
                    }}
                    aria-label="Open its folder"
                    title="Open its folder"
                  >
                    <FolderOpen size={14} />
                  </button>
                </label>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
