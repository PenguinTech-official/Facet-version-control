import { useEffect, useRef, useState } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import type { FileEntry } from '@shared/fs'
import { kindOf, type Kind } from './fileTypes'

/** Vexa's Refine: narrow the folder (or the search results) by type, size and date. */

export type TypeFilter = 'folders' | 'documents' | 'images' | 'videos' | 'music' | 'code' | 'archives' | 'fonts' | 'models'
export type SizeFilter = 'any' | 'small' | 'medium' | 'large' | 'huge'
export type DateFilter = 'any' | 'today' | 'week' | 'month' | 'year' | 'older'

export interface Refinement {
  types: TypeFilter[]
  size: SizeFilter
  date: DateFilter
}

export const NO_REFINEMENT: Refinement = { types: [], size: 'any', date: 'any' }

const TYPES: { id: TypeFilter; label: string; kinds: Kind[] }[] = [
  { id: 'folders', label: 'Folders', kinds: ['folder'] },
  { id: 'documents', label: 'Documents', kinds: ['text', 'pdf', 'sheet', 'slides'] },
  { id: 'images', label: 'Images', kinds: ['image'] },
  { id: 'videos', label: 'Videos', kinds: ['video'] },
  { id: 'music', label: 'Music', kinds: ['audio'] },
  { id: 'code', label: 'Code', kinds: ['code'] },
  { id: 'archives', label: 'Archives', kinds: ['archive'] },
  { id: 'fonts', label: 'Fonts', kinds: ['font'] },
  { id: 'models', label: '3D models', kinds: ['model'] }
]

const MB = 1024 * 1024
const SIZES: { id: SizeFilter; label: string; test(n: number): boolean }[] = [
  { id: 'any', label: 'Any size', test: () => true },
  { id: 'small', label: 'Under 1 MB', test: (n) => n < MB },
  { id: 'medium', label: '1–100 MB', test: (n) => n >= MB && n < 100 * MB },
  { id: 'large', label: '100 MB–1 GB', test: (n) => n >= 100 * MB && n < 1024 * MB },
  { id: 'huge', label: 'Over 1 GB', test: (n) => n >= 1024 * MB }
]

const DAY = 86_400_000
const startOfToday = (): number => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const DATES: { id: DateFilter; label: string; test(t: number, now: number): boolean }[] = [
  { id: 'any', label: 'Any time', test: () => true },
  { id: 'today', label: 'Today', test: (t) => t >= startOfToday() },
  { id: 'week', label: 'Past week', test: (t, now) => t >= now - 7 * DAY },
  { id: 'month', label: 'Past month', test: (t, now) => t >= now - 30 * DAY },
  { id: 'year', label: 'Past year', test: (t, now) => t >= now - 365 * DAY },
  { id: 'older', label: 'Older than a year', test: (t, now) => t > 0 && t < now - 365 * DAY }
]

export const refineCount = (r: Refinement): number => r.types.length + (r.size !== 'any' ? 1 : 0) + (r.date !== 'any' ? 1 : 0)

/** "Documents, past month": what's applied, for the toolbar and the status bar. */
export function refineSummary(r: Refinement): string {
  const parts = [
    ...r.types.map((t) => TYPES.find((x) => x.id === t)?.label ?? t),
    ...(r.size !== 'any' ? [SIZES.find((x) => x.id === r.size)?.label ?? ''] : []),
    ...(r.date !== 'any' ? [DATES.find((x) => x.id === r.date)?.label ?? ''] : [])
  ]
  return parts.map((p, i) => (i === 0 ? p : p.charAt(0).toLowerCase() + p.slice(1))).join(', ')
}

/** A test for entries; null when nothing is refined. */
export function refineTest(r: Refinement): ((e: FileEntry) => boolean) | null {
  if (!refineCount(r)) return null
  const kinds = new Set(r.types.flatMap((t) => TYPES.find((x) => x.id === t)?.kinds ?? []))
  const size = SIZES.find((x) => x.id === r.size)!
  const date = DATES.find((x) => x.id === r.date)!
  const now = Date.now()
  return (e) => {
    if (kinds.size && !kinds.has(kindOf(e))) return false
    // A size applies to files (a folder's size isn't known without adding it up).
    if (r.size !== 'any' && (e.isDir || !size.test(e.size))) return false
    if (r.date !== 'any' && !date.test(e.modified, now)) return false
    return true
  }
}

export function RefineButton({ value, onChange }: { value: Refinement; onChange(r: Refinement): void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const n = refineCount(value)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])

  const toggleType = (t: TypeFilter): void => onChange({ ...value, types: value.types.includes(t) ? value.types.filter((x) => x !== t) : [...value.types, t] })

  return (
    <span className="refine" ref={ref}>
      <button className={`refine-btn${n ? ' on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" title={n ? `Refined: ${refineSummary(value)}` : 'Refine by type, size and date'}>
        <SlidersHorizontal size={14} />
        Refine{n ? ` · ${n}` : ''}
      </button>
      {open && (
        <div className="refine-pop" role="dialog" aria-label="Refine">
          <div className="refine-group">
            <div className="refine-label">Type</div>
            <div className="refine-chips">
              {TYPES.map((t) => (
                <button key={t.id} className={`refine-chip${value.types.includes(t.id) ? ' on' : ''}`} aria-pressed={value.types.includes(t.id)} onClick={() => toggleType(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="refine-group">
            <div className="refine-label">Size</div>
            <div className="refine-chips">
              {SIZES.map((s) => (
                <button key={s.id} className={`refine-chip${value.size === s.id ? ' on' : ''}`} aria-pressed={value.size === s.id} onClick={() => onChange({ ...value, size: s.id })}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="refine-group">
            <div className="refine-label">Modified</div>
            <div className="refine-chips">
              {DATES.map((d) => (
                <button key={d.id} className={`refine-chip${value.date === d.id ? ' on' : ''}`} aria-pressed={value.date === d.id} onClick={() => onChange({ ...value, date: d.id })}>
                  {d.label}
                </button>
              ))}
            </div>
          </div>
          <div className="refine-foot">
            <button className="link-btn" onClick={() => onChange(NO_REFINEMENT)} disabled={!n}>
              <X size={12} /> Clear all
            </button>
            <button className="btn small" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        </div>
      )}
    </span>
  )
}
