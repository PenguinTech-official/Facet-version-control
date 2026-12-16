/**
 * Long file jobs (copy, move, delete, archives) with progress. The main process runs them and sends a JobInfo
 * to the window that started each one as it changes; the window shows them in its progress panel.
 */

export type JobKind = 'copy' | 'move' | 'delete' | 'archive'
export type JobState = 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

export interface JobInfo {
  id: number
  kind: JobKind
  /** "Copying 124 items to D:\Backup", "Compressing photos.7z" */
  title: string
  /** The item being worked on now. */
  current?: string
  /** Progress in `unit`s; total 0 = not known yet (still counting). */
  done: number
  total: number
  unit: 'bytes' | 'items' | 'percent'
  /** Per second, in `unit`s (averaged over the last few seconds). */
  speed: number
  itemsDone: number
  itemsTotal: number
  state: JobState
  error?: string
  canPause: boolean
  started: number
}

export const JOBS_IPC = {
  update: 'jobs:update',
  pause: 'jobs:pause',
  resume: 'jobs:resume',
  cancel: 'jobs:cancel'
} as const

/** "6 s left", "2 min left"; '' when it can't be told yet. */
export function timeLeft(j: JobInfo): string {
  if (j.state !== 'running' || !j.total || j.speed <= 0) return ''
  const s = Math.ceil((j.total - j.done) / j.speed)
  if (!Number.isFinite(s) || s <= 0) return ''
  if (s < 60) return `${s} s left`
  if (s < 3600) return `${Math.round(s / 60)} min left`
  return `${(s / 3600).toFixed(1)} h left`
}
