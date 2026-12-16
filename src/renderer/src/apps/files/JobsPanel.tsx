import { useEffect, useRef, useState } from 'react'
import { Check, Copy, FileArchive, MoveRight, Pause, Play, RotateCcw, Trash2, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { formatSize } from '@shared/fs'
import { timeLeft, type JobInfo, type JobKind } from '@shared/jobs'

/**
 * Copy, move, delete and archive jobs of this window. A pill in the status bar (a small ring and "2 jobs · 58%")
 * opens a list above it, like a downloads menu: one tile per job with a coloured icon, a bar, speed and time left,
 * pause and cancel. The list opens by itself when a job starts or fails, and closes on a click outside or Escape.
 * Finished jobs stay a few seconds; failed ones until dismissed.
 */

const ICONS: Record<JobKind, LucideIcon> = { copy: Copy, move: MoveRight, delete: Trash2, archive: FileArchive }
const COLORS: Record<JobKind, string> = { copy: '#0EA5E9', move: '#8B5CF6', delete: '#F43F5E', archive: '#EC4899' }
/** A finished job stays this long before it leaves the list. */
const KEEP_DONE_MS = 4000
/** Jobs quicker than this never show (no flash for a single small file). */
const SHOW_AFTER_MS = 400

const active = (j: JobInfo): boolean => j.state === 'running' || j.state === 'paused'

/** All jobs of this window; `onFinished` gets each job when it ends. */
export function useJobs(onFinished?: (j: JobInfo) => void): JobInfo[] {
  const [jobs, setJobs] = useState<JobInfo[]>([])
  const finished = useRef(onFinished)
  finished.current = onFinished
  useEffect(
    () =>
      window.facet.jobs.onUpdate((j) => {
        setJobs((list) => {
          const i = list.findIndex((x) => x.id === j.id)
          return i < 0 ? [...list, j] : list.map((x, n) => (n === i ? j : x))
        })
        if (!active(j)) {
          finished.current?.(j)
          if (j.state !== 'failed') setTimeout(() => setJobs((list) => list.filter((x) => x.id !== j.id)), KEEP_DONE_MS)
        }
      }),
    []
  )
  return jobs
}

function percent(j: JobInfo): number {
  if (j.state === 'done') return 100
  // -1 = not known yet: a moving bar, only while the job runs.
  return j.total ? Math.min(100, Math.floor((j.done / j.total) * 100)) : active(j) ? -1 : 0
}

function detail(j: JobInfo): string {
  if (j.state === 'done') return j.unit === 'bytes' && j.total ? `Done · ${formatSize(j.total)}` : 'Done'
  if (j.state === 'cancelled') return 'Cancelled'
  if (j.state === 'failed') return j.error ?? 'Failed'
  const parts: string[] = []
  if (j.state === 'paused') parts.push('Paused')
  else {
    if (j.unit === 'bytes' && j.speed > 0) parts.push(`${formatSize(j.speed)}/s`)
    if (j.unit === 'items' && j.speed > 0) parts.push(`${Math.round(j.speed)} items/s`)
    const left = timeLeft(j)
    if (left) parts.push(left)
    if (!j.total && j.unit === 'bytes') parts.push('Counting…')
  }
  if (j.unit === 'bytes' && j.total) parts.push(`${formatSize(j.done)} of ${formatSize(j.total)}`)
  if (j.itemsTotal > 1) parts.push(`${j.itemsDone.toLocaleString()} of ${j.itemsTotal.toLocaleString()}`)
  else if (j.unit === 'items' && j.total) parts.push(`${j.done.toLocaleString()} of ${j.total.toLocaleString()}`)
  return parts.join(' · ')
}

/** A small progress ring; `p` < 0 spins. */
function Ring({ p, size = 14, color }: { p: number; size?: number; color?: string }): React.JSX.Element {
  const r = size / 2 - 2
  const c = 2 * Math.PI * r
  return (
    <svg className={`job-ring${p < 0 ? ' busy' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} className="track" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        className="value"
        style={{ stroke: color, strokeDasharray: c, strokeDashoffset: p < 0 ? c * 0.7 : c * (1 - p / 100) }}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  )
}

/** Jobs old enough to show (or finished); re-renders once the youngest crosses SHOW_AFTER_MS. */
function useShown(jobs: JobInfo[]): JobInfo[] {
  const [, tick] = useState(0)
  const waiting = jobs.some((j) => active(j) && Date.now() - j.started < SHOW_AFTER_MS)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => tick((n) => n + 1), SHOW_AFTER_MS)
    return () => clearTimeout(t)
  }, [waiting, jobs])
  return jobs.filter((j) => !active(j) || Date.now() - j.started >= SHOW_AFTER_MS)
}

function JobTile({ j, onDismiss }: { j: JobInfo; onDismiss: (id: number) => void }): React.JSX.Element {
  const Icon = j.state === 'done' ? Check : j.state === 'failed' ? TriangleAlert : ICONS[j.kind]
  const p = percent(j)
  const color = j.state === 'failed' ? '#F43F5E' : j.state === 'done' ? '#22C55E' : COLORS[j.kind]
  return (
    <div className={`job-tile ${j.state}`} role="status">
      <span className="job-icon" style={{ background: color }}>
        <Icon size={16} aria-hidden />
      </span>
      <div className="job-body">
        <div className="job-line">
          <span className="job-title" title={j.title}>
            {j.title}
          </span>
          {active(j) && p >= 0 && <span className="job-percent">{p}%</span>}
        </div>
        <span className={`job-bar${p < 0 ? ' busy' : ''}`}>
          <span style={{ width: p < 0 ? undefined : `${p}%`, background: j.state === 'paused' || j.state === 'cancelled' ? undefined : color }} />
        </span>
        <div className="job-detail" title={j.state === 'failed' ? j.error : undefined}>
          {detail(j)}
        </div>
        {active(j) && j.current && (
          <div className="job-current" title={j.current}>
            {j.current}
          </div>
        )}
      </div>
      <div className="job-actions">
        {active(j) && j.canPause && (
          <button
            className="icon-btn"
            onClick={() => (j.state === 'paused' ? window.facet.jobs.resume(j.id) : window.facet.jobs.pause(j.id))}
            aria-label={j.state === 'paused' ? 'Resume' : 'Pause'}
            title={j.state === 'paused' ? 'Resume' : 'Pause'}
          >
            {j.state === 'paused' ? <Play size={14} /> : <Pause size={14} />}
          </button>
        )}
        <button
          className="icon-btn"
          onClick={() => (active(j) ? window.facet.jobs.cancel(j.id) : onDismiss(j.id))}
          aria-label={active(j) ? 'Cancel' : 'Dismiss'}
          title={active(j) ? 'Cancel' : 'Dismiss'}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}

/**
 * The status-bar pill and the list it opens. With `pill` false (no status bar, as on Zyvera's start screen)
 * only the list shows, whenever there are jobs.
 */
export function JobsCenter({
  jobs,
  open,
  onOpenChange,
  onDismiss,
  pill = true
}: {
  jobs: JobInfo[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onDismiss: (id: number) => void
  pill?: boolean
}): React.JSX.Element | null {
  const shown = useShown(jobs)
  const root = useRef<HTMLDivElement>(null)
  // Open by itself when a new job shows up.
  const seen = useRef(new Set<number>())
  useEffect(() => {
    let fresh = false
    for (const j of shown) if (!seen.current.has(j.id)) (seen.current.add(j.id), (fresh = active(j) || fresh))
    if (fresh) onOpenChange(true)
  }, [shown, onOpenChange])
  // Close on a click outside or Escape.
  useEffect(() => {
    if (!open || !pill) return
    const down = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) onOpenChange(false)
    }
    const key = (e: KeyboardEvent): void => {
      // First Escape only closes the list (the file list's own Escape clears the selection).
      if (e.key === 'Escape') (e.stopPropagation(), onOpenChange(false))
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open, pill, onOpenChange])

  if (!shown.length) return null
  const running = shown.filter(active)
  const failed = shown.filter((j) => j.state === 'failed').length
  const known = running.filter((j) => j.total)
  const total = known.reduce((n, j) => n + (j.unit === 'bytes' ? j.total : 0), 0)
  const p = total
    ? Math.floor((known.reduce((n, j) => n + (j.unit === 'bytes' ? j.done : 0), 0) / total) * 100)
    : known.length
      ? Math.floor(known.reduce((n, j) => n + percent(j), 0) / known.length)
      : running.length
        ? -1
        : 100
  const label = running.length
    ? `${running.length === 1 ? '1 job' : `${running.length} jobs`}${p >= 0 ? ` · ${p}%` : ''}`
    : failed
      ? `${failed === 1 ? '1 job' : `${failed} jobs`} failed`
      : shown.every((j) => j.state === 'cancelled')
        ? 'Cancelled'
        : 'All done'
  const pausable = running.filter((j) => j.canPause)
  const allPaused = pausable.length > 0 && pausable.every((j) => j.state === 'paused')
  const finished = shown.filter((j) => !active(j))

  return (
    <div className="jobs-center" ref={root}>
      {(open || !pill) && (
        <section className={`jobs-popover${pill ? '' : ' floating'}`} aria-label="Jobs">
          <div className="jobs-list">
            {shown.map((j) => (
              <JobTile key={j.id} j={j} onDismiss={onDismiss} />
            ))}
          </div>
          {(pausable.length > 0 || finished.length > 0) && (
            <div className="jobs-foot">
              {pausable.length > 0 ? (
                <button
                  className="link-btn"
                  onClick={() => pausable.forEach((j) => (allPaused ? window.facet.jobs.resume(j.id) : j.state === 'running' && window.facet.jobs.pause(j.id)))}
                >
                  {allPaused ? <RotateCcw size={12} /> : <Pause size={12} />} {allPaused ? 'Resume all' : 'Pause all'}
                </button>
              ) : (
                <span />
              )}
              {finished.length > 0 && (
                <button className="link-btn" onClick={() => finished.forEach((j) => onDismiss(j.id))}>
                  Clear finished
                </button>
              )}
            </div>
          )}
        </section>
      )}
      {pill && (
        <button
          className={`jobs-pill${failed && !running.length ? ' error' : ''}${open ? ' open' : ''}`}
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          title={open ? 'Hide jobs' : 'Show jobs'}
        >
          {failed && !running.length ? <TriangleAlert size={12} /> : running.length ? <Ring p={p} /> : <Check size={12} />}
          {label}
        </button>
      )}
    </div>
  )
}
