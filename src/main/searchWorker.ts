import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, watch, type Dirent, type FSWatcher } from 'node:fs'
import { readdir, readFile, rename, stat, lstat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isHiddenName, type FileEntry } from '@shared/fs'
import type { SearchEvent } from '@shared/search'

/**
 * Vexa's name search, in a utility process so a big index never slows the windows.
 *
 * Each searched folder gets an index of every name under it: names, parents and flags in flat arrays, so
 * a search is one pass over memory (a million names in tens of milliseconds). Folders are read with readdir
 * only, never a stat per file (that's what makes Windows slow), 32 at a time. The first search streams results
 * while the folders are read. A recursive watcher keeps the index current, and the index is saved to disk:
 * the next session answers at once from it while it's checked again in the background.
 */

export type SearchWorkerRequest =
  | { type: 'search'; id: number; roots: string[]; query: string; limit: number; hidden: boolean; cacheDir: string }
  | { type: 'cancel'; id: number }
  /** Load the saved indexes for these folders ahead of a search (the search box got focus). */
  | { type: 'warm'; roots: string[]; cacheDir: string }

const port = process.parentPort
/** Timings, in development only (search.ts sets FACET_SEARCH_LOG and shows the output). */
const log = process.env.FACET_SEARCH_LOG ? (msg: string): void => console.log(msg) : (): void => undefined

const DIR = 1
const DEAD = 2
const LINK = 4
const HIDDEN = 8

/** Reading this many folders at once is ~15x faster than one at a time on Windows (see UV_THREADPOOL_SIZE). */
const CONCURRENCY = 32
/** An index stops growing here (about 400 MB of memory). */
const MAX_ENTRIES = 4_000_000
/** More pending changes than this: read everything again instead (C:\ sees tens of thousands while it's read). */
const MAX_DIRTY = 250_000
/** Changes applied in one go in the background; a search applies at most SEARCH_APPLY itself first. */
const APPLY_CHUNK = 2000
const SEARCH_APPLY = 300
/** Indexes kept in memory; the least recently used beyond this are dropped (their saved copy stays). */
const MAX_INDEXES = 4
/** Sizes and dates are looked up for this many of the first results. */
const DETAILS_FOR = 300
/** Folders at the top of a drive that are never read: Windows' own, and full of noise. */
const SKIP_AT_DRIVE = new Set(['$recycle.bin', 'system volume information', '$windows.~bt', '$windows.~ws', '$winreagent', 'config.msi', '$sysreset'])
/** Saved index layout; older files are ignored. */
const FORMAT = 2

/** Normalised key for a folder: lower case, no trailing slash (but "c:\" keeps it). */
function keyOf(p: string): string {
  let k = p.replace(/\//g, '\\').toLowerCase()
  while (k.length > 3 && k.endsWith('\\')) k = k.slice(0, -1)
  if (/^[a-z]:$/.test(k)) k += '\\'
  return k
}
const isDrive = (key: string): boolean => /^[a-z]:\\$/.test(key)

class Index {
  names: string[] = []
  lower: string[] = []
  parent: number[] = []
  flags: number[] = []
  /** `${parent}/${lower name}` → entry (only live entries; "/" can't be in a Windows name). Made when first needed. */
  private map: Map<string, number> | null = null
  /** Paths of folders, while building results (cleared when entries change). */
  dirPaths = new Map<number, string>()
  ready = false
  /** Loaded from disk and being read again; answers may be out of date. */
  stale = false
  truncated = false
  dirty = new Set<string>()
  overflow = false
  dead = 0
  watcher: FSWatcher | null = null
  lastUsed = Date.now()
  /** Called with each range of entries added while reading. */
  onAdded = new Set<(from: number, to: number) => void>()
  /** Called when reading has finished (or a fresh index replaced this one). */
  onReady = new Set<() => void>()
  saveTimer: NodeJS.Timeout | null = null
  applyTimer: NodeJS.Timeout | null = null
  replacing = false

  constructor(
    public root: string,
    public key: string,
    public cacheDir: string
  ) {}

  get size(): number {
    return this.names.length
  }

  /** A saved index needs no lookups to be searched, so its ~200 ms map is only made for the first change or subfolder. */
  get children(): Map<string, number> {
    if (!this.map) {
      const m = new Map<string, number>()
      for (let i = 0; i < this.names.length; i++) if (!(this.flags[i] & DEAD)) m.set(`${this.parent[i]}/${this.lower[i]}`, i)
      this.map = m
    }
    return this.map
  }

  add(name: string, parent: number, flags: number): number {
    const i = this.names.length
    const lower = name.toLowerCase()
    this.names.push(name)
    this.lower.push(lower === name ? name : lower)
    this.parent.push(parent)
    this.flags.push(flags | (isHiddenName(name) ? HIDDEN : 0))
    this.map?.set(`${parent}/${lower}`, i)
    return i
  }

  kill(i: number): void {
    if (this.flags[i] & DEAD) return
    this.flags[i] |= DEAD
    this.children.delete(`${this.parent[i]}/${this.lower[i]}`)
    this.dead++
    this.dirPaths.clear()
  }

  /** Full path of an entry; folder paths are remembered, so siblings don't walk up the tree again. */
  pathOf(i: number): string {
    const p = this.parent[i]
    return (p < 0 ? this.rootSlash : this.dirPath(p) + '\\') + this.names[i]
  }

  private dirPath(d: number): string {
    let s = this.dirPaths.get(d)
    if (s === undefined) {
      s = this.pathOf(d)
      if (this.dirPaths.size > 200_000) this.dirPaths.clear()
      this.dirPaths.set(d, s)
    }
    return s
  }

  private get rootSlash(): string {
    return (this.slashed ??= /[\\/]$/.test(this.root) ? this.root : this.root + '\\')
  }

  private slashed: string | undefined

  /** The entry at a path under the root (-1 for the root itself), or undefined if it isn't indexed. */
  find(path: string): number | undefined {
    const k = keyOf(path)
    if (k === this.key) return -1
    const prefix = isDrive(this.key) ? this.key : this.key + '\\'
    if (!k.startsWith(prefix)) return undefined
    let p = -1
    for (const seg of k.slice(prefix.length).split('\\')) {
      const c = this.children.get(`${p}/${seg}`)
      if (c === undefined) return undefined
      p = c
    }
    return p
  }
}

const indexes = new Map<string, Index>()

// ---------- reading folders ----------

function flagsOf(d: Dirent): number {
  return d.isDirectory() ? DIR : d.isSymbolicLink() ? LINK : 0
}

/** Reads every folder under the root into the index, CONCURRENCY folders at a time, breadth first. */
async function build(ix: Index): Promise<void> {
  const queue: { i: number; path: string }[] = [{ i: -1, path: ix.root }]
  let head = 0
  let active = 0
  await new Promise<void>((done) => {
    const pump = (): void => {
      while (active < CONCURRENCY && head < queue.length) {
        const { i, path } = queue[head++]
        active++
        readdir(path, { withFileTypes: true })
          .then((list) => {
            const from = ix.size
            for (const d of list) {
              if (ix.size >= MAX_ENTRIES) {
                ix.truncated = true
                break
              }
              if (i === -1 && isDrive(ix.key) && SKIP_AT_DRIVE.has(d.name.toLowerCase())) continue
              const f = flagsOf(d)
              const c = ix.add(d.name, i, f)
              if (f & DIR) queue.push({ i: c, path: join(path, d.name) })
            }
            if (ix.size > from) for (const cb of ix.onAdded) cb(from, ix.size)
          })
          .catch(() => undefined) // no permission: skip that folder
          .finally(() => {
            active--
            // Free the queue's memory as it's used up.
            if (head > 50_000 && head * 2 > queue.length) {
              queue.splice(0, head)
              head = 0
            }
            if (head >= queue.length && active === 0) done()
            else pump()
          })
      }
    }
    pump()
  })
}

/** Reads one folder and everything under it, synchronously (for folders that appear while watching). */
function readInto(ix: Index, i: number, path: string): void {
  const stack = [{ i, path }]
  while (stack.length && ix.size < MAX_ENTRIES) {
    const { i: p, path: dir } = stack.pop()!
    let list: Dirent[]
    try {
      list = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const d of list) {
      if (ix.children.has(`${p}/${d.name.toLowerCase()}`)) continue
      const f = flagsOf(d)
      const c = ix.add(d.name, p, f)
      if (f & DIR) stack.push({ i: c, path: join(dir, d.name) })
    }
  }
}

function startWatching(ix: Index): void {
  try {
    ix.watcher = watch(ix.root, { recursive: true }, (_event, name) => {
      if (!name || ix.dirty.size >= MAX_DIRTY) ix.overflow = true
      else ix.dirty.add(name)
      // Apply changes as they come (a busy drive changes all the time), but only once reading has finished.
      if (ix.ready) scheduleApply(ix)
    })
    ix.watcher.on('error', () => (ix.overflow = true))
  } catch {
    ix.watcher = null // can't watch (a network drive): changes show after the index is read again
  }
}

/** Applies pending changes in the background, APPLY_CHUNK at a time so searches get answered in between. */
function scheduleApply(ix: Index, ms = 2000): void {
  if (ix.applyTimer) return
  ix.applyTimer = setTimeout(() => {
    ix.applyTimer = null
    if (indexes.get(ix.key) !== ix) return
    const t = Date.now()
    const n = ix.dirty.size
    const ok = applyChanges(ix, APPLY_CHUNK)
    log(`${ix.key}: applied ${Math.min(n, APPLY_CHUNK)} of ${n} changes in ${Date.now() - t} ms`)
    if (!ok) {
      if (!ix.replacing) {
        ix.stale = true
        rebuild(ix.root, ix.key, ix.cacheDir, ix)
      }
      return
    }
    if (ix.dirty.size) scheduleApply(ix, 0)
  }, ms)
}

/**
 * Brings the index up to date with what the watcher saw, at most `budget` changes (the rest stay pending).
 * Returns false if it has to be read again instead.
 */
function applyChanges(ix: Index, budget = Infinity): boolean {
  if (ix.overflow) return false
  if (!ix.dirty.size) return true
  let paths: string[]
  if (ix.dirty.size <= budget) {
    paths = [...ix.dirty]
    ix.dirty.clear()
  } else {
    paths = []
    for (const p of ix.dirty) {
      paths.push(p)
      if (paths.length >= budget) break
    }
    for (const p of paths) ix.dirty.delete(p)
  }
  paths.sort((a, b) => a.length - b.length) // parents first
  for (const rel of paths) {
    const segs = rel.split(/[\\/]/).filter(Boolean)
    if (!segs.length) continue
    if (isDrive(ix.key) && SKIP_AT_DRIVE.has(segs[0].toLowerCase())) continue
    // The nearest indexed parent; a missing one is added with everything in it.
    let p = -1
    let k = 0
    for (; k < segs.length - 1; k++) {
      const c = ix.children.get(`${p}/${segs[k].toLowerCase()}`)
      if (c === undefined || !(ix.flags[c] & DIR)) break
      p = c
    }
    const name = segs[k]
    const full = join(ix.root, ...segs.slice(0, k + 1))
    const existing = ix.children.get(`${p}/${name.toLowerCase()}`)
    let st: ReturnType<typeof lstatSync> | undefined
    try {
      st = lstatSync(full)
    } catch {
      st = undefined
    }
    if (!st) {
      if (existing !== undefined) ix.kill(existing)
      continue
    }
    const f = st.isDirectory() ? DIR : st.isSymbolicLink() ? LINK : 0
    if (existing !== undefined) {
      if ((ix.flags[existing] & (DIR | LINK)) === f) {
        if (ix.names[existing] !== name) {
          ix.names[existing] = name // renamed to another case
          ix.dirPaths.clear()
        }
        continue
      }
      ix.kill(existing) // a file became a folder or the other way round
    }
    const i = ix.add(name, p, f)
    if (f & DIR) readInto(ix, i, full)
  }
  // Many deleted entries: read again rather than keep scanning past them.
  if (ix.dead > 100_000 && ix.dead * 3 > ix.size) return false
  scheduleSave(ix)
  return true
}

// ---------- saving ----------

const fileOf = (ix: Index): string => join(ix.cacheDir, createHash('sha1').update(ix.key).digest('hex').slice(0, 20) + '.json')

function scheduleSave(ix: Index, ms = 15_000): void {
  if (ix.saveTimer) clearTimeout(ix.saveTimer)
  ix.saveTimer = setTimeout(() => void save(ix), ms)
}

/** Writes the live entries (renumbered) to the cache folder. */
async function save(ix: Index): Promise<void> {
  ix.saveTimer = null
  if (!ix.ready || ix.stale || ix.replacing) return
  const t = Date.now()
  const map = new Int32Array(ix.size).fill(-1)
  const names: string[] = []
  const parent: number[] = []
  const flags: number[] = []
  for (let i = 0; i < ix.size; i++) {
    if (ix.flags[i] & DEAD) continue
    const p = ix.parent[i]
    if (p >= 0 && map[p] < 0) continue // under a deleted folder (parents always come first)
    map[i] = names.length
    names.push(ix.names[i])
    parent.push(p < 0 ? -1 : map[p])
    flags.push(ix.flags[i] & (DIR | LINK | HIDDEN))
  }
  try {
    mkdirSync(ix.cacheDir, { recursive: true })
    const file = fileOf(ix)
    await writeFile(file + '.tmp', JSON.stringify({ v: FORMAT, root: ix.root, names, parent, flags }))
    await rename(file + '.tmp', file)
    log(`${ix.key}: saved ${names.length} names in ${Date.now() - t} ms`)
  } catch {
    /* the cache is only a speed-up */
  }
}

/** The saved index for a folder, or null. */
async function load(root: string, key: string, cacheDir: string): Promise<Index | null> {
  const ix = new Index(root, key, cacheDir)
  const t = Date.now()
  try {
    const data = JSON.parse(await readFile(fileOf(ix), 'utf8')) as { v: number; root: string; names: string[]; parent: number[]; flags: number[] }
    if (data.v !== FORMAT || keyOf(data.root) !== key || data.parent.length !== data.names.length || data.flags.length !== data.names.length) return null
    // The arrays as they are (saved flags include HIDDEN): about 4x faster than adding a million names one by one.
    ix.names = data.names
    ix.parent = data.parent
    ix.flags = data.flags
    ix.lower = data.names.map((n) => {
      const l = n.toLowerCase()
      return l === n ? n : l
    })
    log(`${key}: loaded ${ix.size} saved names in ${Date.now() - t} ms`)
    return ix
  } catch {
    return null
  }
}

// ---------- finding an index ----------

/** Keeps memory in check: drops indexes inside another ready one, then the least recently used. */
function prune(): void {
  const all = [...indexes.values()]
  for (const ix of all) {
    if (!ix.ready || ix.onAdded.size || ix.onReady.size) continue
    const outer = all.find((o) => o !== ix && o.ready && !o.stale && o.find(ix.root) !== undefined && o.key !== ix.key)
    if (outer) drop(ix)
  }
  const left = [...indexes.values()].sort((a, b) => a.lastUsed - b.lastUsed)
  while (left.length > MAX_INDEXES) {
    const ix = left.shift()!
    if (ix.ready && !ix.onAdded.size && !ix.onReady.size) drop(ix)
  }
}

function drop(ix: Index): void {
  if (ix.saveTimer) {
    clearTimeout(ix.saveTimer)
    void save(ix)
  }
  if (ix.applyTimer) clearTimeout(ix.applyTimer)
  ix.watcher?.close()
  if (indexes.get(ix.key) === ix) indexes.delete(ix.key)
}

/** Reads a folder from scratch into a new index; `old` (a saved or outdated one) answers until it's done. */
function rebuild(root: string, key: string, cacheDir: string, old?: Index): Index {
  const ix = new Index(root, key, cacheDir)
  if (old) old.replacing = true
  startWatching(ix)
  if (!old) indexes.set(key, ix)
  const t = Date.now()
  void build(ix).then(() => {
    log(`${key}: read ${ix.size} names in ${Date.now() - t} ms${old ? ' (replacing the saved index)' : ''}`)
    ix.ready = true
    scheduleApply(ix, 0) // what changed while reading
    if (old) {
      if (old.applyTimer) clearTimeout(old.applyTimer)
      if (old.saveTimer) clearTimeout(old.saveTimer)
      old.watcher?.close()
      indexes.set(key, ix)
      for (const cb of old.onReady) cb()
      old.onReady.clear()
    }
    for (const cb of ix.onReady) cb()
    ix.onReady.clear()
    void save(ix)
    prune()
  })
  return ix
}

const loading = new Map<string, Promise<Index | null>>()

/** The index to search a folder with, and where in it the folder is: an index of the folder or of a folder above it. */
async function indexFor(root: string, cacheDir: string): Promise<{ ix: Index; at: number }> {
  const key = keyOf(root)
  // Best: a ready index (even a saved one being checked again: it answers now and again when that's done),
  // the one of this very folder or the closest above it; else this folder's index that's still being read.
  let best: { ix: Index; at: number } | null = null
  const better = (ix: Index, than: Index): boolean => (ix.ready !== than.ready ? ix.ready : ix.key.length > than.key.length)
  for (const ix of indexes.values()) {
    if (ix.key !== key && !ix.ready) continue
    const at = ix.find(root)
    if (at === undefined) continue
    if (!best || better(ix, best.ix)) best = { ix, at }
  }
  if (best) {
    if (best.ix.ready && !applyChanges(best.ix, SEARCH_APPLY) && !best.ix.replacing) {
      best.ix.stale = true
      rebuild(best.ix.root, best.ix.key, cacheDir, best.ix)
    }
    best.ix.lastUsed = Date.now()
    return best
  }
  // Nothing in memory: the saved index (then read the folder again behind it), else read it now.
  if (!loading.has(key)) loading.set(key, load(root, key, cacheDir))
  const saved = await loading.get(key)!
  loading.delete(key)
  const again = indexes.get(key)
  if (again) return { ix: again, at: -1 }
  if (saved) {
    saved.ready = true
    saved.stale = true
    indexes.set(key, saved)
    rebuild(root, key, cacheDir, saved)
    return { ix: saved, at: -1 }
  }
  return { ix: rebuild(root, key, cacheDir), at: -1 }
}

/** Loads a folder's saved index ahead of a search, if there is one (reading it again behind). Never reads a folder from scratch. */
async function warm(root: string, cacheDir: string): Promise<void> {
  const key = keyOf(root)
  for (const ix of indexes.values()) if (ix.find(root) !== undefined) return
  if (loading.has(key)) return
  const p = load(root, key, cacheDir)
  loading.set(key, p)
  const saved = await p
  loading.delete(key)
  if (!saved || indexes.has(key)) return
  saved.ready = true
  saved.stale = true
  indexes.set(key, saved)
  rebuild(root, key, cacheDir, saved)
}

// ---------- matching ----------

interface Matcher {
  test(lower: string): boolean
  /** 0 = the whole name (or its name without extension), 1 = starts with it, 2 = starts a word, 3 = anywhere. */
  rank(lower: string): number
}

function matcher(query: string): Matcher | null {
  const terms: string[] = []
  for (const m of query.toLowerCase().matchAll(/"([^"]*)"|(\S+)/g)) {
    const t = m[1] ?? m[2]
    if (t) terms.push(t)
  }
  if (!terms.length) return null
  const tests = terms.map((t): ((s: string) => boolean) => {
    if (/[*?]/.test(t)) {
      const re = new RegExp('^' + t.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 's')
      return (s) => re.test(s)
    }
    return (s) => s.includes(t)
  })
  const first = terms.find((t) => !/[*?]/.test(t))
  const whole = terms.filter((t) => !/[*?]/.test(t)).join(' ')
  return {
    test: tests.length === 1 ? tests[0] : (s) => tests.every((t) => t(s)),
    rank(s) {
      if (!first) return 1
      const dot = s.lastIndexOf('.')
      if (s === whole || (dot > 0 && s.slice(0, dot) === whole)) return 0
      if (s.startsWith(first)) return 1
      const at = s.indexOf(first)
      return at > 0 && !/[a-z0-9]/.test(s[at - 1]) ? 2 : 3
    }
  }
}

/** Whether entry i is under `at` (-1 = the index's root), alive, and (unless hidden is on) not hidden. */
function within(ix: Index, i: number, at: number, hidden: boolean): boolean {
  if (i === at || ix.flags[i] & DEAD) return false
  if (!hidden && ix.flags[i] & HIDDEN) return false
  for (let j = ix.parent[i]; j >= 0; j = ix.parent[j]) {
    if (j === at) return true
    if (ix.flags[j] & DEAD) return false
    if (!hidden && ix.flags[j] & HIDDEN) return false
  }
  return at === -1
}

function entryOf(ix: Index, i: number): FileEntry {
  const name = ix.names[i]
  const isDir = !!(ix.flags[i] & DIR)
  return { name, path: ix.pathOf(i), isDir, size: 0, modified: 0, created: 0, ext: isDir ? '' : extname(name).slice(1).toLowerCase(), hidden: !!(ix.flags[i] & HIDDEN), isLink: !!(ix.flags[i] & LINK) }
}

// ---------- searches ----------

interface Active {
  id: number
  roots: string[]
  m: Matcher
  limit: number
  hidden: boolean
  cacheDir: string
  started: number
  answered?: boolean
  cancelled: boolean
  /** Undoes the listeners this search added to indexes. */
  cleanup: (() => void)[]
}

const active = new Map<number, Active>()

const send = (e: SearchEvent): void => port.postMessage(e)

/** Every match in the given places, best first; total counts all of them. */
function query(a: Active, places: { ix: Index; at: number }[]): { hits: FileEntry[]; total: number } {
  const buckets: { ix: Index; i: number }[][] = [[], [], [], []]
  let total = 0
  const cap = a.limit
  for (const { ix, at } of places) {
    const { lower } = ix
    for (let i = 0, n = ix.size; i < n; i++) {
      if (!a.m.test(lower[i]) || !within(ix, i, at, a.hidden)) continue
      total++
      const r = a.m.rank(lower[i])
      // Entries come shallow-first, so each bucket is already in a sensible order.
      if (buckets[r].length < cap) buckets[r].push({ ix, i })
    }
  }
  const hits: FileEntry[] = []
  for (const b of buckets) for (const h of b) if (hits.length < cap) hits.push(entryOf(h.ix, h.i))
  return { hits, total }
}

async function details(a: Active, hits: FileEntry[]): Promise<void> {
  const first = hits.slice(0, DETAILS_FOR)
  const out: FileEntry[] = []
  for (let k = 0; k < first.length && !a.cancelled; k += 64) {
    const batch = await Promise.all(
      first.slice(k, k + 64).map(async (e) => {
        try {
          const s = await stat(e.path).catch(() => lstat(e.path))
          return { ...e, isDir: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, modified: s.mtimeMs, created: s.birthtimeMs }
        } catch {
          return null
        }
      })
    )
    for (const e of batch) if (e) out.push(e)
  }
  if (!a.cancelled) send({ id: a.id, kind: 'details', entries: out })
}

async function runSearch(a: Active): Promise<void> {
  const places = await Promise.all(a.roots.map((r) => indexFor(r, a.cacheDir)))
  if (a.cancelled) return
  const finish = (): void => {
    if (a.cancelled) return
    const t = Date.now()
    const ready = places.map((p) => (p.ix.ready ? p : null))
    if (ready.some((p) => !p)) return // still reading one of them
    // An index may have been replaced by a fresh one since: search the current ones.
    const now = places.map((p) => {
      const cur = indexes.get(p.ix.key)
      if (cur && cur !== p.ix && cur.ready) {
        const at = cur.find(a.roots[places.indexOf(p)])
        if (at !== undefined) return { ix: cur, at }
      }
      return p
    })
    places.splice(0, places.length, ...now)
    const t0 = Date.now()
    for (const p of places) applyChanges(p.ix, SEARCH_APPLY)
    const t1 = Date.now()
    const { hits, total } = query(a, places)
    log(`search #${a.id}: waited ${t0 - a.started} ms, changes ${t1 - t0} ms, query ${Date.now() - t1} ms over ${places.map((p) => `${p.ix.key} (${p.ix.size}${p.ix.stale ? ', saved' : ''})`).join(', ')}`)
    const stale = places.some((p) => p.ix.stale)
    // The first answer counts from the request; answers after a fresh read count only their own search.
    const ms = Date.now() - (a.answered ? t : a.started)
    a.answered = true
    send({ id: a.id, kind: 'done', hits, total, ms, indexed: places.reduce((n, p) => n + p.ix.size - p.ix.dead, 0), stale })
    void details(a, hits)
    // A saved index being read again: search again when the fresh one is ready.
    for (const p of places) {
      if (!p.ix.stale) continue
      p.ix.onReady.add(finish)
      a.cleanup.push(() => p.ix.onReady.delete(finish))
    }
  }

  const building = places.filter((p) => !p.ix.ready)
  if (!building.length) return finish()

  // First time: send what matches as the folders are read.
  let pending: FileEntry[] = []
  let sentHits = 0
  let lastSend = 0
  let timer: NodeJS.Timeout | null = null
  const flush = (): void => {
    timer = null
    lastSend = Date.now()
    if (a.cancelled) return
    const scanned = places.reduce((n, p) => n + p.ix.size, 0)
    if (pending.length) send({ id: a.id, kind: 'hits', hits: pending, scanned })
    else send({ id: a.id, kind: 'progress', scanned })
    pending = []
  }
  for (const p of building) {
    const onAdded = (from: number, to: number): void => {
      if (sentHits < a.limit) {
        for (let i = from; i < to && sentHits < a.limit; i++) {
          if (a.m.test(p.ix.lower[i]) && within(p.ix, i, p.at, a.hidden)) {
            pending.push(entryOf(p.ix, i))
            sentHits++
          }
        }
      }
      if (!timer) timer = setTimeout(flush, Math.max(0, 120 - (Date.now() - lastSend)))
    }
    p.ix.onAdded.add(onAdded)
    const onReady = (): void => {
      p.ix.onAdded.delete(onAdded)
      if (timer) clearTimeout(timer)
      timer = null
      finish()
    }
    p.ix.onReady.add(onReady)
    a.cleanup.push(() => {
      p.ix.onAdded.delete(onAdded)
      p.ix.onReady.delete(onReady)
    })
  }
  // What's already there: folders read so far, and places whose index is ready.
  for (const p of places) {
    if (p.ix.ready) {
      for (const h of query(a, [p]).hits) if (sentHits < a.limit) (pending.push(h), sentHits++)
    } else {
      for (let i = 0; i < p.ix.size && sentHits < a.limit; i++) {
        if (a.m.test(p.ix.lower[i]) && within(p.ix, i, p.at, a.hidden)) (pending.push(entryOf(p.ix, i)), sentHits++)
      }
    }
  }
  flush()
}

function cancel(id: number): void {
  const a = active.get(id)
  if (!a) return
  a.cancelled = true
  for (const c of a.cleanup) c()
  active.delete(id)
}

port.on('message', (e: { data: SearchWorkerRequest }) => {
  const msg = e.data
  if (msg.type === 'cancel') return cancel(msg.id)
  if (msg.type === 'warm') {
    for (const r of msg.roots) void warm(r, msg.cacheDir)
    return
  }
  const m = matcher(msg.query)
  if (!m) return send({ id: msg.id, kind: 'done', hits: [], total: 0, ms: 0, indexed: 0, stale: false })
  const a: Active = { id: msg.id, roots: msg.roots, m, limit: msg.limit, hidden: msg.hidden, cacheDir: msg.cacheDir, started: Date.now(), cancelled: false, cleanup: [] }
  active.set(a.id, a)
  runSearch(a).catch((err) => send({ id: a.id, kind: 'error', error: (err as Error).message }))
})

// Save what changed before the process goes away.
process.on('exit', () => {
  for (const ix of indexes.values()) if (ix.saveTimer) clearTimeout(ix.saveTimer)
})
