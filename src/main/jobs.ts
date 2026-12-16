import { ipcMain, type WebContents } from 'electron'
import { JOBS_IPC, type JobInfo, type JobKind } from '@shared/jobs'

/**
 * Tracks long file jobs and reports them to the window that started them (throttled to ~8 updates a second).
 * The code doing the work calls progress(), and checkpoint() between steps: that waits while the job is paused
 * and throws JobCancelled once the user cancels.
 */

export class JobCancelled extends Error {
  constructor() {
    super('Cancelled.')
  }
}

const UPDATE_MS = 120
/** Speed is averaged over this window. */
const SPEED_MS = 3000

export class Job {
  readonly info: JobInfo
  private timer: NodeJS.Timeout | null = null
  private samples: { t: number; done: number }[] = []
  private resumeWaiters: (() => void)[] = []
  private cancelled = false
  /** Called when the user cancels (for jobs that can't stop at a checkpoint, like 7-Zip). */
  onCancel?: () => void

  constructor(
    private sender: WebContents,
    id: number,
    kind: JobKind,
    title: string,
    unit: JobInfo['unit'],
    canPause: boolean
  ) {
    this.info = { id, kind, title, done: 0, total: 0, unit, speed: 0, itemsDone: 0, itemsTotal: 0, state: 'running', canPause, started: Date.now() }
    this.send()
  }

  get isCancelled(): boolean {
    return this.cancelled
  }

  setTitle(title: string): void {
    this.info.title = title
    this.schedule()
  }

  /** Sets totals (once known) and progress. */
  progress(p: Partial<Pick<JobInfo, 'done' | 'total' | 'current' | 'itemsDone' | 'itemsTotal'>>): void {
    Object.assign(this.info, p)
    this.schedule()
  }

  /** Adds to the work done. */
  add(amount: number, current?: string): void {
    this.info.done += amount
    if (current !== undefined) this.info.current = current
    this.schedule()
  }

  /** Waits while paused; throws JobCancelled when cancelled. */
  async checkpoint(): Promise<void> {
    if (this.cancelled) throw new JobCancelled()
    if (this.info.state === 'paused') await new Promise<void>((r) => this.resumeWaiters.push(r))
    if (this.cancelled) throw new JobCancelled()
  }

  pause(): void {
    if (this.info.state !== 'running' || !this.info.canPause) return
    this.info.state = 'paused'
    this.info.speed = 0
    this.samples = []
    this.send()
  }

  resume(): void {
    if (this.info.state !== 'paused') return
    this.info.state = 'running'
    this.send()
    for (const r of this.resumeWaiters.splice(0)) r()
  }

  cancel(): void {
    if (this.cancelled || !['running', 'paused'].includes(this.info.state)) return
    this.cancelled = true
    for (const r of this.resumeWaiters.splice(0)) r()
    this.onCancel?.()
  }

  finish(): void {
    this.end('done')
  }

  fail(err: unknown): void {
    if (err instanceof JobCancelled || this.cancelled) return this.end('cancelled')
    this.end('failed', err instanceof Error ? err.message.replace(/^\w+: /, '') : String(err))
  }

  private end(state: JobInfo['state'], error?: string): void {
    if (!['running', 'paused'].includes(this.info.state)) return
    this.info.state = state
    this.info.error = error
    this.info.speed = 0
    if (state === 'done' && this.info.total) this.info.done = this.info.total
    this.send()
    jobs.delete(this.info.id)
  }

  private schedule(): void {
    if (!this.timer) this.timer = setTimeout(() => this.send(), UPDATE_MS)
  }

  private send(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = Date.now()
    if (this.info.state === 'running') {
      this.samples.push({ t: now, done: this.info.done })
      while (this.samples.length > 2 && now - this.samples[0].t > SPEED_MS) this.samples.shift()
      const first = this.samples[0]
      const dt = (now - first.t) / 1000
      if (dt > 0.3) this.info.speed = (this.info.done - first.done) / dt
    }
    if (!this.sender.isDestroyed()) this.sender.send(JOBS_IPC.update, { ...this.info })
  }
}

const jobs = new Map<number, Job>()
let nextId = 1

export function startJob(sender: WebContents, kind: JobKind, title: string, opts: { unit?: JobInfo['unit']; canPause?: boolean } = {}): Job {
  const job = new Job(sender, nextId++, kind, title, opts.unit ?? 'bytes', opts.canPause ?? true)
  jobs.set(job.info.id, job)
  return job
}

/** Runs work as a job: finishes or fails it, and passes the result (or error) on. */
export async function runJob<T>(job: Job, work: (job: Job) => Promise<T>): Promise<T> {
  try {
    const r = await work(job)
    job.finish()
    return r
  } catch (err) {
    job.fail(err)
    throw err
  }
}

export function setupJobs(): void {
  const get = (id: unknown): Job | undefined => (typeof id === 'number' ? jobs.get(id) : undefined)
  ipcMain.on(JOBS_IPC.pause, (_e, id: unknown) => get(id)?.pause())
  ipcMain.on(JOBS_IPC.resume, (_e, id: unknown) => get(id)?.resume())
  ipcMain.on(JOBS_IPC.cancel, (_e, id: unknown) => get(id)?.cancel())
}
