import { app } from 'electron'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Folder, MessageFull, MessageSummary } from '@shared/mail'

/**
 * Elaris' mail kept on this PC for reading offline: each account's folders, the lists of the folders that were
 * opened, and full messages (opened ones, plus the Inbox's last N days fetched in the background). Attachments
 * aren't kept (only their names and sizes). Lives in %APPDATA%\Facet\mail\mail-cache\<account>.
 */

/** Newest messages kept per folder list. */
const LIST_MAX = 1000

const root = (): string => join(app.getPath('userData'), 'mail-cache')
const dir = (id: string): string => join(root(), id.replace(/[^a-z0-9]/gi, ''))
const key = (folder: string): string => createHash('sha1').update(folder).digest('hex').slice(0, 16)

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, JSON.stringify(data))
}

export const loadFolders = (id: string): Promise<Folder[] | undefined> => readJson<Folder[]>(join(dir(id), 'folders.json'))
export const saveFolders = (id: string, f: Folder[]): Promise<void> => writeJson(join(dir(id), 'folders.json'), f).catch(() => undefined)

const listPath = (id: string, folder: string): string => join(dir(id), `list-${key(folder)}.json`)

export async function loadList(id: string, folder: string): Promise<MessageSummary[]> {
  return (await readJson<MessageSummary[]>(listPath(id, folder))) ?? []
}

/** One write at a time per list file, so merges don't lose each other's work. */
const listQueue = new Map<string, Promise<void>>()

/** Changes a folder's saved list (merge new messages, drop moved ones, update flags). */
export function patchList(id: string, folder: string, fn: (list: MessageSummary[]) => MessageSummary[]): Promise<void> {
  const p = listPath(id, folder)
  const run = (listQueue.get(p) ?? Promise.resolve()).then(async () => {
    const next = fn(await loadList(id, folder))
      .sort((a, b) => b.date - a.date)
      .slice(0, LIST_MAX)
    await writeJson(p, next)
  })
  const safe = run.catch(() => undefined)
  listQueue.set(p, safe)
  return safe
}

/** Adds or refreshes messages; with `full` (the server's whole page from the newest), drops ones gone from it. */
export function mergeList(id: string, folder: string, msgs: MessageSummary[], full = false): Promise<void> {
  return patchList(id, folder, (list) => {
    const byUid = new Map(list.map((m) => [m.uid, m]))
    if (full && msgs.length) {
      // Messages in the range the server just listed that aren't there any more were moved or deleted.
      const oldest = Math.min(...msgs.map((m) => m.uid))
      for (const m of list) if (m.uid >= oldest) byUid.delete(m.uid)
    }
    for (const m of msgs) byUid.set(m.uid, m)
    return [...byUid.values()]
  })
}

const msgDir = (id: string): string => join(dir(id), 'messages')
const msgName = (folder: string, uid: number, date: number): string => `${key(folder)}-${uid}-${date}.json`

export async function loadMessage(id: string, folder: string, uid: number): Promise<MessageFull | undefined> {
  const prefix = `${key(folder)}-${uid}-`
  const names = await readdir(msgDir(id)).catch(() => [] as string[])
  const name = names.find((n) => n.startsWith(prefix))
  return name ? readJson<MessageFull>(join(msgDir(id), name)) : undefined
}

/** uids of a folder that are saved in full. */
export async function savedUids(id: string, folder: string): Promise<Set<number>> {
  const prefix = `${key(folder)}-`
  const names = await readdir(msgDir(id)).catch(() => [] as string[])
  return new Set(names.filter((n) => n.startsWith(prefix)).map((n) => Number(n.split('-')[1])))
}

export async function saveMessage(id: string, folder: string, m: MessageFull): Promise<void> {
  await writeJson(join(msgDir(id), msgName(folder, m.uid, m.date)), m).catch(() => undefined)
}

export async function removeMessages(id: string, folder: string, uids: number[]): Promise<void> {
  const drop = new Set(uids.map((u) => `${key(folder)}-${u}-`))
  const names = await readdir(msgDir(id)).catch(() => [] as string[])
  await Promise.all(names.filter((n) => drop.has(n.slice(0, n.indexOf('-', 17) + 1))).map((n) => rm(join(msgDir(id), n), { force: true })))
}

/** Drops saved messages older than `days` (0: keep only the newest 200 opened). */
export async function prune(id: string, days: number): Promise<void> {
  const names = await readdir(msgDir(id)).catch(() => [] as string[])
  const dated = names.map((n) => ({ n, date: Number(n.replace(/\.json$/, '').split('-')[2]) || 0 }))
  const cutoff = days > 0 ? Date.now() - days * 86_400_000 : 0
  const old = days > 0 ? dated.filter((x) => x.date < cutoff) : dated.sort((a, b) => b.date - a.date).slice(200)
  await Promise.all(old.map((x) => rm(join(msgDir(id), x.n), { force: true })))
}

export const forget = (id: string): Promise<void> => rm(dir(id), { recursive: true, force: true }).catch(() => undefined)
