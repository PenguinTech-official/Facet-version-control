import type { Bookmark, HistoryEntry, Suggestion } from '@shared/browser'
import { JsonFile } from '../jsonFile'

/** History and bookmarks for normal (not private) browsing. */

const MAX_HISTORY = 10000

const history = new Map<string, HistoryEntry>()
const bookmarks = new Map<string, Bookmark>()

const historyFile = new JsonFile('history.json', () => [...history.values()], 2000)
const bookmarksFile = new JsonFile('bookmarks.json', () => [...bookmarks.values()], 300)

const isWebUrl = (url: unknown): url is string => typeof url === 'string' && /^https?:\/\//i.test(url) && url.length < 4096
const cleanTitle = (t: unknown): string => (typeof t === 'string' ? t.slice(0, 500) : '')
const cleanIcon = (f: unknown): string | undefined =>
  typeof f === 'string' && f.startsWith('data:image/') && f.length < 200_000 ? f : undefined

export function loadLibrary(): void {
  const h = historyFile.read()
  if (Array.isArray(h)) {
    for (const e of h) {
      if (isWebUrl(e?.url) && typeof e.lastVisit === 'number') {
        history.set(e.url, { url: e.url, title: cleanTitle(e.title), favicon: cleanIcon(e.favicon), visits: Number(e.visits) || 1, lastVisit: e.lastVisit })
      }
    }
  }
  const b = bookmarksFile.read()
  if (Array.isArray(b)) {
    for (const e of b) {
      if (isWebUrl(e?.url)) bookmarks.set(e.url, { url: e.url, title: cleanTitle(e.title), favicon: cleanIcon(e.favicon), added: Number(e.added) || Date.now() })
    }
  }
}

export function addVisit(input: { url?: unknown; title?: unknown; favicon?: unknown }): void {
  if (!isWebUrl(input.url)) return
  const url = input.url
  const prev = history.get(url)
  const title = cleanTitle(input.title) || prev?.title || ''
  const favicon = cleanIcon(input.favicon) ?? prev?.favicon
  // A title or icon update for the page we just recorded is not a new visit.
  const isUpdate = prev && Date.now() - prev.lastVisit < 30_000
  history.delete(url) // re-insert so the Map stays ordered by recency
  history.set(url, { url, title, favicon, visits: (prev?.visits ?? 0) + (isUpdate ? 0 : 1), lastVisit: Date.now() })
  if (history.size > MAX_HISTORY) history.delete(history.keys().next().value as string)

  const bm = bookmarks.get(url)
  if (bm && favicon && bm.favicon !== favicon) {
    bm.favicon = favicon
    bookmarksFile.save()
  }
  historyFile.save()
}

export function suggest(query: unknown, limit = 6): Suggestion[] {
  if (typeof query !== 'string') return []
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const now = Date.now()
  const scored: { s: Suggestion; score: number }[] = []

  const consider = (url: string, title: string, favicon: string | undefined, kind: Suggestion['kind'], weight: number): void => {
    const u = url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '')
    const t = title.toLowerCase()
    let score = 0
    for (const w of words) {
      if (u.startsWith(w)) score += 30
      else if (u.includes(w)) score += 12
      else if (t.includes(w)) score += 8
      else return
    }
    scored.push({ s: { url, title, favicon, kind }, score: score + weight })
  }

  for (const b of bookmarks.values()) consider(b.url, b.title, b.favicon, 'bookmark', 25)
  for (const h of history.values()) {
    if (bookmarks.has(h.url)) continue
    const days = (now - h.lastVisit) / 86_400_000
    consider(h.url, h.title, h.favicon, 'history', Math.min(h.visits, 20) * 2 - Math.min(days, 30) * 0.5)
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s)
}

export function topSites(limit = 8): HistoryEntry[] {
  // One entry per site, the most visited page of it.
  const bySite = new Map<string, HistoryEntry>()
  for (const h of history.values()) {
    let host: string
    try {
      host = new URL(h.url).host
    } catch {
      continue
    }
    const cur = bySite.get(host)
    if (!cur || h.visits > cur.visits) bySite.set(host, h)
  }
  return [...bySite.values()].sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit).slice(0, limit)
}

export function listBookmarks(): Bookmark[] {
  return [...bookmarks.values()].sort((a, b) => b.added - a.added)
}

/** Adds the page if it isn't bookmarked, removes it if it is. Returns whether it is now bookmarked. */
export function toggleBookmark(input: { url?: unknown; title?: unknown; favicon?: unknown }): boolean {
  if (!isWebUrl(input.url)) return false
  if (bookmarks.delete(input.url)) {
    bookmarksFile.save()
    return false
  }
  bookmarks.set(input.url, { url: input.url, title: cleanTitle(input.title) || input.url, favicon: cleanIcon(input.favicon), added: Date.now() })
  bookmarksFile.save()
  return true
}

/** Adds bookmarks and pages from another browser. What's here already stays as it is (visits count together). */
export function addImported(
  marks: { url: string; title: string; at: number }[],
  pages: { url: string; title: string; visits: number; at: number }[]
): { bookmarks: number; pages: number } {
  const now = Date.now()
  let added = 0
  for (const m of marks) {
    if (!isWebUrl(m.url) || bookmarks.has(m.url)) continue
    bookmarks.set(m.url, { url: m.url, title: cleanTitle(m.title) || m.url, added: m.at > 0 ? Math.min(m.at, now) : now })
    added++
  }
  let fresh = 0
  for (const p of pages) {
    if (!isWebUrl(p.url)) continue
    const have = history.get(p.url)
    if (!have) fresh++
    history.set(p.url, {
      url: p.url,
      title: have?.title || cleanTitle(p.title),
      favicon: have?.favicon,
      // The larger count, not the sum: importing twice changes nothing.
      visits: Math.max(have?.visits ?? 0, p.visits),
      lastVisit: Math.max(have?.lastVisit ?? 0, Math.min(p.at, now))
    })
  }
  // The Map is kept from oldest to newest.
  const sorted = [...history.values()].sort((a, b) => a.lastVisit - b.lastVisit).slice(-MAX_HISTORY)
  history.clear()
  for (const h of sorted) history.set(h.url, h)
  if (added) bookmarksFile.save()
  if (pages.length) historyFile.save()
  return { bookmarks: added, pages: fresh }
}

/** History, newest first; every word of the query must appear in the address or title. */
export function listHistory(query: unknown, limit = 300): HistoryEntry[] {
  const words = typeof query === 'string' ? query.toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 10) : []
  const max = Math.min(Math.max(1, Number(limit) || 300), 2000)
  const all = [...history.values()] // oldest first
  const out: HistoryEntry[] = []
  for (let i = all.length - 1; i >= 0 && out.length < max; i--) {
    const text = (all[i].url + ' ' + all[i].title).toLowerCase()
    if (words.every((w) => text.includes(w))) out.push(all[i])
  }
  return out
}

export function removeHistory(url: unknown): void {
  if (typeof url === 'string' && history.delete(url)) historyFile.save()
}

export function clearHistory(): void {
  history.clear()
  historyFile.save()
}
