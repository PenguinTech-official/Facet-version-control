import { app, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { copyFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BROWSER_IPC, type ImportResult, type ImportSource } from '@shared/browser'
import { addImported } from './library'

/** Bookmarks and history from Chrome and Edge on this PC. Only read: nothing in those browsers changes. Never passwords. */

const BROWSERS = [
  { id: 'chrome', name: 'Chrome', dir: ['Google', 'Chrome', 'User Data'] },
  { id: 'edge', name: 'Edge', dir: ['Microsoft', 'Edge', 'User Data'] }
] as const

/** (While developing, FACET_DEV_LOCALAPPDATA points this at made-up profiles.) */
const base = (): string => (!app.isPackaged && process.env.FACET_DEV_LOCALAPPDATA) || process.env.LOCALAPPDATA || ''

function sources(): ImportSource[] {
  const out: ImportSource[] = []
  for (const b of BROWSERS) {
    const dir = join(base(), ...b.dir)
    if (!existsSync(dir)) continue
    let names: Record<string, { name?: string }> = {}
    try {
      names = (JSON.parse(readFileSync(join(dir, 'Local State'), 'utf8')) as { profile?: { info_cache?: typeof names } }).profile?.info_cache ?? {}
    } catch {
      /* the folder's name will do */
    }
    for (const p of readdirSync(dir)) {
      if (!/^(Default|Profile \d+)$/.test(p) || !(existsSync(join(dir, p, 'Bookmarks')) || existsSync(join(dir, p, 'History')))) continue
      out.push({ id: `${b.id}/${p}`, name: `${b.name}: ${names[p]?.name || p}` })
    }
  }
  return out
}

interface Node {
  type?: string
  name?: string
  url?: string
  date_added?: string
  children?: Node[]
}

/** Chrome counts from 1601 (in millionths of a second). */
const time = (ms: number): number => Math.round(ms - 11_644_473_600_000)

async function importFrom(id: unknown): Promise<ImportResult> {
  const known = sources().find((s) => s.id === id)
  if (!known) return { error: "That browser isn't here any more." }
  const [browser, profile] = known.id.split('/')
  const dir = join(base(), ...BROWSERS.find((b) => b.id === browser)!.dir, profile)
  const bookmarks: { url: string; title: string; at: number }[] = []
  const visits: { url: string; title: string; visits: number; at: number }[] = []
  try {
    if (existsSync(join(dir, 'Bookmarks'))) {
      const roots = (JSON.parse(readFileSync(join(dir, 'Bookmarks'), 'utf8')) as { roots?: Record<string, Node> }).roots ?? {}
      const walk = (n: Node): void => {
        if (n?.type === 'url' && n.url) bookmarks.push({ url: n.url, title: n.name ?? '', at: time((Number(n.date_added) || 0) / 1000) })
        for (const c of n?.children ?? []) walk(c)
      }
      Object.values(roots).forEach(walk)
    }
  } catch {
    return { error: "The bookmarks couldn't be read." }
  }
  if (existsSync(join(dir, 'History'))) {
    // A copy: the browser may be using its own.
    const copy = join(app.getPath('temp'), `auralis-import-${randomUUID()}`)
    try {
      await copyFile(join(dir, 'History'), copy)
      const db = new DatabaseSync(copy)
      try {
        for (const r of db.prepare('SELECT url, title, visit_count, last_visit_time / 1000 AS ms FROM urls WHERE hidden = 0 AND last_visit_time > 0 ORDER BY last_visit_time DESC LIMIT 10000').all())
          visits.push({ url: String(r.url), title: String(r.title ?? ''), visits: Number(r.visit_count) || 1, at: time(Number(r.ms)) })
      } finally {
        db.close()
      }
    } catch (e) {
      console.warn('[import] history', e)
      return { ...addImported(bookmarks, []), error: `The history couldn't be read. Close ${known.name.split(':')[0]} and try again.` }
    } finally {
      for (const end of ['', '-journal', '-wal', '-shm']) await rm(copy + end, { force: true }).catch(() => undefined)
    }
  }
  return addImported(bookmarks, visits)
}

export function setupImport(changed: () => void): void {
  ipcMain.handle(BROWSER_IPC.importSources, () => sources())
  ipcMain.handle(BROWSER_IPC.importRun, async (_e, id: unknown) => {
    const r = await importFrom(id)
    changed()
    return r
  })
}
