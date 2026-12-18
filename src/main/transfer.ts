import { shell, type WebContents } from 'electron'
import { constants, existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readlink, rename, rm, symlink, utimes } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { OpResult } from '@shared/fs'
import type { ClashChoice } from '@shared/vexa'
import { JobCancelled, runJob, startJob, type Job } from './jobs'
import { uniqueName } from './paths'

/**
 * Copy, move and Recycle Bin jobs with progress (bytes, speed, time left), pause and cancel.
 * Small files go through the system copy, several at once; big ones one at a time in 8 MB pieces (reading the next
 * while writing the last), so the progress moves and pause/cancel act at once. Cancelling keeps what's finished
 * and removes a half-copied file.
 */

/** Files under this size are copied in one go by Windows (CopyFileEx). */
const SMALL = 8 * 1024 * 1024
const CHUNK = 8 * 1024 * 1024
/** Files copied at once: many small files go much faster in parallel. */
const PARALLEL = 6

interface FileStep {
  from: string
  to: string
  size: number
  atime: Date
  mtime: Date
  link?: boolean
  /** Replaces a file that's there (the user chose Replace, or a merged folder's file). */
  replace?: boolean
}

interface Plan {
  dirs: string[]
  files: FileStep[]
  bytes: number
}

const fail = (err: unknown): OpResult => ({ ok: false, error: err instanceof Error ? err.message.replace(/^\w+: /, '') : String(err) })

/** Lists everything under src to copy to target (folders first, in order). */
async function planCopy(src: string, target: string, plan: Plan, job: Job, replace = false): Promise<void> {
  const s = await lstat(src)
  if (s.isSymbolicLink()) {
    if (replace) await rm(target, { force: true }).catch(() => undefined)
    plan.files.push({ from: src, to: target, size: 0, atime: s.atime, mtime: s.mtime, link: true })
    return
  }
  if (!s.isDirectory()) {
    plan.files.push({ from: src, to: target, size: s.size, atime: s.atime, mtime: s.mtime, replace })
    plan.bytes += s.size
    return
  }
  plan.dirs.push(target)
  const list = await readdir(src)
  // Show that something's happening while a big folder is counted.
  job.progress({ itemsTotal: plan.files.length, total: plan.bytes, current: basename(src) })
  await job.checkpoint()
  for (const name of list) await planCopy(join(src, name), join(target, name), plan, job, replace)
}

async function copyOne(f: FileStep, job: Job): Promise<void> {
  await job.checkpoint()
  const name = basename(f.from)
  if (f.link) {
    await symlink(await readlink(f.from), f.to)
  } else if (f.size < SMALL) {
    await copyFile(f.from, f.to, f.replace ? 0 : constants.COPYFILE_EXCL)
    job.add(f.size, name)
  } else {
    const src = await open(f.from, 'r')
    let dst
    try {
      dst = await open(f.to, f.replace ? 'w' : 'wx')
      const out = dst
      // Reads the next piece while the last one is written (as fast as Windows' own copy, and it can stop).
      const bufs = [Buffer.allocUnsafe(CHUNK), Buffer.allocUnsafe(CHUNK)]
      let k = 0
      let pos = 0
      let r = await src.read(bufs[0], 0, CHUNK, 0)
      while (r.bytesRead) {
        const n = r.bytesRead
        const write = out.write(bufs[k], 0, n, pos)
        pos += n
        k ^= 1
        const next = src.read(bufs[k], 0, CHUNK, pos)
        await write
        job.add(n, name)
        try {
          await job.checkpoint()
        } catch (err) {
          await next.catch(() => undefined)
          throw err
        }
        r = await next
      }
      await dst.close()
      dst = undefined
      await utimes(f.to, f.atime, f.mtime).catch(() => undefined)
    } catch (err) {
      await dst?.close().catch(() => undefined)
      if (dst !== undefined || err instanceof JobCancelled) await rm(f.to, { force: true }).catch(() => undefined) // half-copied
      throw err
    } finally {
      await src.close().catch(() => undefined)
    }
  }
  job.progress({ itemsDone: job.info.itemsDone + 1 })
}

async function runPlan(plan: Plan, job: Job): Promise<void> {
  for (const d of plan.dirs) await mkdir(d, { recursive: true })
  let next = 0
  let error: unknown = null
  // Big files take turns: several at once only makes a disk seek back and forth.
  let bigTurn: Promise<void> = Promise.resolve()
  const worker = async (): Promise<void> => {
    while (next < plan.files.length && !error) {
      const f = plan.files[next++]
      try {
        if (f.size >= SMALL) {
          const mine = bigTurn.then(() => copyOne(f, job))
          bigTurn = mine.catch(() => undefined)
          await mine
        } else await copyOne(f, job)
      } catch (err) {
        error ??= err
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  if (error) throw error
  // Folders keep their dates after their files are written.
}

const items = (n: number): string => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)
const folderName = (p: string): string => basename(p) || p

/**
 * Copies or moves items into destDir, as a job with progress. A name that's taken gets the user's choice (by source
 * path): replace (a folder onto a folder merges, replacing the files in it), skip, or keep both ("name (2).ext",
 * also the default). The result's pairs say where each item went (for undo).
 */
export async function copyOrMove(sender: WebContents, sources: string[], destDir: string, move: boolean, choices: Record<string, ClashChoice> = {}): Promise<OpResult> {
  const job = startJob(sender, move ? 'move' : 'copy', `${move ? 'Moving' : 'Copying'} ${items(sources.length)} to ${folderName(destDir)}`)
  try {
    const pairs: [string, string][] = []
    const paths = await runJob(job, async () => {
      const done: string[] = []
      const plan: Plan = { dirs: [], files: [], bytes: 0 }
      const toDelete: string[] = []
      const dest = resolve(destDir)
      if (!existsSync(dest)) throw new Error(`The folder "${folderName(destDir)}" doesn't exist any more.`)
      const taken = new Set<string>()
      for (const src of sources) {
        const from = resolve(src)
        if (dest === from || dest.toLowerCase().startsWith(from.toLowerCase() + '\\') || dest.startsWith(from + '/')) {
          throw new Error(`Can't put "${basename(src)}" inside itself.`)
        }
        if (move && dirname(from).toLowerCase() === dest.toLowerCase()) continue // already there
        const there = join(destDir, basename(src))
        const clash = !taken.has(basename(src).toLowerCase()) && existsSync(there)
        const choice = clash ? (choices[src] ?? 'keep') : 'keep'
        if (choice === 'skip') continue
        let target: string
        let replace = false
        if (choice === 'replace') {
          const [a, b] = await Promise.all([lstat(from), lstat(there)])
          // A file can't replace a folder (or the other way): kept as both.
          replace = a.isDirectory() === b.isDirectory()
        }
        // A free name, also among the items of this job (two sources can have the same name).
        if (replace) target = there
        else target = join(destDir, uniqueName(basename(src), (n) => taken.has(n.toLowerCase()) || existsSync(join(destDir, n))))
        taken.add(basename(target).toLowerCase())
        const merge = replace && (await lstat(there)).isDirectory()
        if (move && !merge) {
          try {
            await rename(from, target) // same drive: instant (Windows replaces a file that's there)
            done.push(target)
            pairs.push([from, target])
            continue
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
            toDelete.push(from) // another drive: copy, then delete
          }
        }
        if (move && merge) toDelete.push(from) // merged in by copying, then removed
        await planCopy(from, target, plan, job, replace)
        done.push(target)
        pairs.push([from, target])
      }
      job.progress({ total: plan.bytes, itemsTotal: plan.files.length })
      await runPlan(plan, job)
      for (const src of toDelete) {
        await job.checkpoint()
        await rm(src, { recursive: true, force: true })
      }
      return done
    })
    return { ok: true, paths, pairs }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Can this file go without asking? A file another program has open, or one this account may not change, makes
 * Windows ask to run as administrator (once per file) or fail the whole job; those are skipped and counted.
 */
async function deletable(p: string): Promise<boolean> {
  try {
    if ((await lstat(p)).isDirectory()) return true
    const h = await open(p, constants.O_RDWR)
    await h.close()
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' ? false : !(code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')
  }
}

/** "Moved 38 items to the Recycle Bin. 2 were skipped: in use or protected." */
function skippedNote(done: string, skipped: string[]): string | undefined {
  if (!skipped.length) return undefined
  const list = skipped.slice(0, 3).map((p) => basename(p)).join(', ')
  return `${done} ${skipped.length === 1 ? '1 item was' : `${skipped.length} items were`} skipped, in use or protected: ${list}${skipped.length > 3 ? ', …' : ''}`
}

/**
 * Moves items to the Recycle Bin one by one, as a job (pausable, cancellable between items). Items that are in
 * use or protected are skipped instead of stopping the job (Temp folders are full of them).
 */
export async function trashItems(sender: WebContents, paths: string[]): Promise<OpResult> {
  const job = startJob(sender, 'delete', `Moving ${items(paths.length)} to the Recycle Bin`, { unit: 'items' })
  job.progress({ total: paths.length, itemsTotal: paths.length })
  const skipped: string[] = []
  try {
    await runJob(job, async () => {
      for (const p of paths) {
        await job.checkpoint()
        job.progress({ current: basename(p) })
        if (await deletable(p)) {
          try {
            await shell.trashItem(p)
          } catch {
            if (existsSync(p)) skipped.push(p)
          }
        } else if (existsSync(p)) skipped.push(p)
        job.add(1)
        job.progress({ itemsDone: job.info.itemsDone + 1 })
      }
    })
    if (skipped.length === paths.length) return { ok: false, error: skippedNote('Nothing was moved.', skipped) ?? '' }
    return { ok: true, note: skippedNote(`Moved ${items(paths.length - skipped.length)} to the Recycle Bin.`, skipped) }
  } catch (err) {
    return fail(err)
  }
}

/** Deletes for good (Shift+Delete), skipping what's in use or protected; no Recycle Bin, no prompts. */
export async function deleteItems(sender: WebContents, paths: string[]): Promise<OpResult> {
  const job = startJob(sender, 'delete', `Deleting ${items(paths.length)}`, { unit: 'items' })
  job.progress({ total: paths.length, itemsTotal: paths.length })
  const skipped: string[] = []
  try {
    await runJob(job, async () => {
      for (const p of paths) {
        await job.checkpoint()
        job.progress({ current: basename(p) })
        // A folder is emptied as far as it can be: what's left is what's in use.
        await rm(p, { recursive: true, force: true, maxRetries: 0 }).catch(() => undefined)
        if (existsSync(p)) skipped.push(p)
        job.add(1)
        job.progress({ itemsDone: job.info.itemsDone + 1 })
      }
    })
    if (skipped.length === paths.length) return { ok: false, error: skippedNote('Nothing was deleted.', skipped) ?? '' }
    return { ok: true, note: skippedNote(`Deleted ${items(paths.length - skipped.length)}.`, skipped) }
  } catch (err) {
    return fail(err)
  }
}
