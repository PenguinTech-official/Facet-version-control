import { shell, type WebContents } from 'electron'
import { constants, existsSync } from 'node:fs'
import { lstat, open, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { OpResult } from '@shared/fs'
import { runJob, startJob } from './jobs'

/** Recycle Bin and permanent-delete jobs with progress, pause and cancel (Devora, Lumora and the other apps). */

const fail = (err: unknown): OpResult => ({ ok: false, error: err instanceof Error ? err.message.replace(/^\w+: /, '') : String(err) })
const items = (n: number): string => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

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
