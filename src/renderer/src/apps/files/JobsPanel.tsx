import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Copy, FileArchive, MoveRight, Pause, Play, Trash2, X, type LucideIcon } from 'lucide-react'
import { formatSize } from '@shared/fs'
import { timeLeft, type JobInfo, type JobKind } from '@shared/jobs'

/**
 * Copy, move, delete and archive jobs of this window, in a panel above the status bar (one row each, with
 * progress, speed, time left, pause and cancel). Finished jobs stay a few seconds; failed ones until dismissed.
 */

const ICONS: Record<JobKind, LucideIcon> = { copy: Copy, move: MoveRight, delete: Trash2, archive: FileArchive }
/** A finished job stays this long before it leaves the panel. */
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

function amount(j: JobInfo): string {
  if (j.unit === 'bytes') return j.total ? `${formatSize(j.done)} of ${formatSize(j.total)}` : 'Counting…'
  if (j.unit === 'items') return `${j.done.toLocaleString()} of ${j.total.toLocaleString()}`
  return ''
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
  const parts = [amount(j)]
  if (j.state === 'paused') parts.push('Paused')
  else {
    if (j.unit === 'bytes' && j.speed > 0) parts.push(`${formatSize(j.speed)}/s`)
    if (j.unit === 'items' && j.speed > 0) parts.push(`${Math.round(j.speed)} items/s`)
    const left = timeLeft(j)
    if (left) parts.push(left)
  }
  if (j.itemsTotal > 1 && j.unit === 'bytes') parts.push(`${j.itemsDone.toLocaleString()} of ${j.itemsTotal.toLocaleString()} files`)
  return parts.filter(Boolean).join(' · ')
}

export function JobsPanel({ jobs, open, onDismiss }: { jobs: JobInfo[]; open: boolean; onDismiss: (id: number) => void }){
  const [now, setNow] = useState(Date.now())
  const waiting = jobs.some((j) => active(j) && now - j.started < SHOW_AFTER_MS)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setNow(Date.now()), SHOW_AFTER_MS)
    return () => clearTimeout(t)
  }, [waiting, jobs])
  const shown = jobs.filter((j) => !active(j) || Date.now() - j.started >= SHOW_AFTER_MS)
  if (!open || !shown.length) return null
  return (
    <section className="jobs-panel" aria-label="Running jobs">
      {shown.map((j) => {
        const Icon = ICONS[j.kind]
        const p = percent(j)
        return (
          <div key={j.id} className={`job-row ${j.state}`} role="status">
            <div className="job-head">
              <Icon size={15} aria-hidden />
              <span className="job-title" title={j.title}>
                {j.title}
              </span>
              <span className="job-percent">{p >= 0 && active(j) ? `${p}%` : ''}</span>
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
            <span className={`meter${p < 0 ? ' busy' : ''}`}>
              <span style={{ width: p < 0 ? undefined : `${p}%` }} />
            </span>
            <div className="job-detail">
              <span>{detail(j)}</span>
              {active(j) && j.current && (
                <span className="job-current" title={j.current}>
                  {j.current}
                </span>
              )}
            </div>
          </div>
        )
      })}
    </section>
  )
}

/** "2 jobs running · 48%" in the status bar; opens and closes the panel. */
export function JobsSummary({ jobs, open, onToggle }: { jobs: JobInfo[]; open: boolean; onToggle: () => void }){
  const running = jobs.filter(active)
  if (!jobs.length) return null
  const failed = jobs.filter((j) => j.state === 'failed').length
  const byBytes = running.filter((j) => j.unit === 'bytes' && j.total)
  const total = byBytes.reduce((n, j) => n + j.total, 0)
  const done = byBytes.reduce((n, j) => n + j.done, 0)
  const label = running.length
    ? `${running.length === 1 ? '1 job' : `${running.length} jobs`} running${total ? ` · ${Math.floor((done / total) * 100)}%` : ''}`
    : failed
      ? `${failed === 1 ? '1 job' : `${failed} jobs`} failed`
      : 'Jobs finished'
  return (
    <button className={`jobs-summary${failed ? ' error' : ''}`} onClick={onToggle} aria-expanded={open} title={open ? 'Hide progress' : 'Show progress'}>
      {label}
      {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
    </button>
  )
}
