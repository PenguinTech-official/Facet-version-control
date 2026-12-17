import { app, ipcMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import { join } from 'node:path'
import { SEARCH_IPC, SEARCH_LIMIT, type SearchEvent } from '@shared/search'
import type { SearchWorkerRequest } from './searchWorker'
import workerPath from './searchWorker?modulePath'

/** Vexa's search: the IPC side. The searching itself happens in searchWorker.ts, in its own process. */

let child: UtilityProcess | null = null
/** Worker search id → the window and the id it gave. */
const owners = new Map<number, { sender: WebContents; id: number }>()
/** Each window's running searches (worker id), by "window id:slot" (Vexa runs one per tab). */
const current = new Map<string, number>()
let next = 1
/** Windows whose closing is already watched (to stop their search). */
const seen = new WeakSet<WebContents>()
const cacheDir = (): string => join(app.getPath('userData'), 'search-index')

function worker(): UtilityProcess {
  if (child) return child
  // More threads for reading folders in parallel (the default 4 makes the first read several times slower).
  const dev = !app.isPackaged
  const c = utilityProcess.fork(workerPath, [], {
    serviceName: 'Facet search',
    env: { ...process.env, UV_THREADPOOL_SIZE: '24', ...(dev ? { FACET_SEARCH_LOG: '1' } : {}) },
    stdio: dev ? 'pipe' : 'ignore'
  })
  // In development the worker logs what each search cost.
  c.stdout?.on('data', (d: Buffer) => process.stdout.write(`[search] ${d}`))
  c.stderr?.on('data', (d: Buffer) => process.stderr.write(`[search] ${d}`))
  c.on('message', (e: SearchEvent) => {
    const owner = owners.get(e.id)
    if (!owner || owner.sender.isDestroyed()) return
    owner.sender.send(SEARCH_IPC.event, { ...e, id: owner.id })
  })
  c.on('exit', () => {
    if (child !== c) return
    child = null
    // Tell the windows their searches stopped.
    for (const o of owners.values()) if (!o.sender.isDestroyed()) o.sender.send(SEARCH_IPC.event, { id: o.id, kind: 'error', error: 'Search stopped unexpectedly.' } satisfies SearchEvent)
    owners.clear()
    current.clear()
  })
  child = c
  return c
}

const post = (msg: SearchWorkerRequest): void => worker().postMessage(msg)

const slotOf = (v: unknown): string => (typeof v === 'string' && v.length < 64 ? v : '')

/** Cancels the window's search in that slot, or (slot undefined) all of its searches. */
function cancelFor(sender: WebContents, slot?: string): void {
  for (const [key, gid] of [...current]) {
    if (slot === undefined ? !key.startsWith(`${sender.id}:`) : key !== `${sender.id}:${slot}`) continue
    current.delete(key)
    owners.delete(gid)
    child?.postMessage({ type: 'cancel', id: gid } satisfies SearchWorkerRequest)
  }
}

const roots = (v: unknown): string[] => (Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string' && r.length > 0 && r.length < 4096).slice(0, 32) : [])

export function setupSearch(): void {
  ipcMain.on(SEARCH_IPC.start, (e, req: unknown) => {
    const r = req as { id?: unknown; roots?: unknown; query?: unknown; hidden?: unknown; limit?: unknown; slot?: unknown }
    if (typeof r?.id !== 'number' || typeof r.query !== 'string') return
    const list = roots(r.roots)
    if (!list.length) return
    const slot = slotOf(r.slot)
    cancelFor(e.sender, slot)
    const gid = next++
    if (!seen.has(e.sender)) {
      seen.add(e.sender)
      const sender = e.sender
      sender.once('destroyed', () => cancelFor(sender))
    }
    owners.set(gid, { sender: e.sender, id: r.id })
    current.set(`${e.sender.id}:${slot}`, gid)
    const limit = typeof r.limit === 'number' ? Math.max(1, Math.min(SEARCH_LIMIT, r.limit)) : SEARCH_LIMIT
    post({ type: 'search', id: gid, roots: list, query: r.query.slice(0, 500), limit, hidden: r.hidden === true, cacheDir: cacheDir() })
  })
  ipcMain.on(SEARCH_IPC.cancel, (e, slot: unknown) => cancelFor(e.sender, slotOf(slot)))
  ipcMain.on(SEARCH_IPC.warm, (_e, v: unknown) => {
    const list = roots(v)
    if (list.length) post({ type: 'warm', roots: list, cacheDir: cacheDir() })
  })
}
