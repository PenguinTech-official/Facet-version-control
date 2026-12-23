import { app, ipcMain } from 'electron'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { isAppId, type AppId } from '@shared/types'
import { RECENT_IPC, RECENT_NEVER, type RecentEntry, type RecentItem } from '@shared/recent'
import { getSettings } from './settings'

/**
 * The recent list shared by every Facet app (see shared/recent.ts). Each app is its own process, so every change
 * reads the file, changes it and writes it back whole (a few KB); the Hub reads it when it opens.
 */

const PER_APP = 15
const TOTAL = 120

const file = (): string => join(app.getPath('appData'), 'Facet', 'recent.json')
let me: AppId = 'hub'

const valid = (x: unknown): x is RecentItem => {
  const v = x as RecentItem
  return !!v && isAppId(v.app) && typeof v.path === 'string' && v.path.length < 4096 && typeof v.at === 'number'
}

function read(): RecentItem[] {
  try {
    const list = JSON.parse(readFileSync(file(), 'utf8'))
    return Array.isArray(list) ? list.filter(valid) : []
  } catch {
    return []
  }
}

function write(list: RecentItem[]): void {
  try {
    mkdirSync(join(app.getPath('appData'), 'Facet'), { recursive: true })
    const tmp = `${file()}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(list))
    renameSync(tmp, file())
  } catch {
    /* not saved: it's only a convenience */
  }
}

const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** Notes that this app opened `path`. */
export function addRecent(path: string, id: AppId = me): void {
  if (RECENT_NEVER.includes(id) || !getSettings().recentItems) return
  if (!isAbsolute(path) || path.length > 4096) return
  const full = resolve(path)
  const list = read().filter((r) => !(r.app === id && same(r.path, full)))
  list.unshift({ app: id, path: full, at: Date.now() })
  // At most PER_APP for each app (a lot of files in one app shouldn't push out everything else), TOTAL in all.
  const count = new Map<AppId, number>()
  const kept = list.filter((r) => {
    const n = (count.get(r.app) ?? 0) + 1
    count.set(r.app, n)
    return n <= PER_APP
  })
  write(kept.slice(0, TOTAL))
}

/** For the Hub: newest first, with what's no longer there left out (network paths aren't checked: that can hang). */
export function listRecent(): RecentEntry[] {
  const out: RecentEntry[] = []
  for (const r of read()) {
    let isDir = false
    if (!r.path.startsWith('\\\\')) {
      try {
        isDir = statSync(r.path).isDirectory()
      } catch {
        continue
      }
    }
    out.push({ ...r, name: basename(r.path) || r.path, isDir })
  }
  return out
}

export function setupRecent(id: AppId): void {
  me = id
  ipcMain.on(RECENT_IPC.add, (_e, path: unknown) => {
    if (typeof path === 'string') addRecent(path)
  })
  if (id !== 'hub') return
  ipcMain.handle(RECENT_IPC.list, () => listRecent())
  ipcMain.handle(RECENT_IPC.remove, (_e, appId: unknown, path: unknown) => {
    if (!isAppId(appId) || typeof path !== 'string') return listRecent()
    write(read().filter((r) => !(r.app === appId && same(r.path, path))))
    return listRecent()
  })
  ipcMain.handle(RECENT_IPC.clear, () => {
    write([])
    return []
  })
}
