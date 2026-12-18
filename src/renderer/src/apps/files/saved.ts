import { useEffect, useState } from 'react'
import type { Refinement } from './Refine'

/**
 * Saved searches (in the sidebar) and how often folders are opened (for "Frequent folders" on Home). Kept in this
 * computer's Vexa settings, shared live between Vexa windows.
 */

export interface SavedSearch {
  id: string
  name: string
  /** The folder searched (and its subfolders). */
  root: string
  query: string
  /** Inside files rather than names. */
  content: boolean
  refine: Refinement
}

const SEARCHES = 'facet.vexa.savedSearches'
const VISITS = 'facet.vexa.visits'
const CHANGED = 'facet-saved-changed'

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback
  } catch {
    return fallback
  }
}
function write(key: string, v: unknown, notify = true): void {
  localStorage.setItem(key, JSON.stringify(v))
  if (notify) window.dispatchEvent(new Event(CHANGED))
}

export const savedSearches = (): SavedSearch[] => read<SavedSearch[]>(SEARCHES, []).filter((s) => s && typeof s.root === 'string')

export function saveSearch(s: Omit<SavedSearch, 'id'>): SavedSearch {
  const item = { ...s, id: Date.now().toString(36) }
  write(SEARCHES, [...savedSearches(), item])
  return item
}

export function removeSearch(id: string): void {
  write(SEARCHES, savedSearches().filter((s) => s.id !== id))
}

export function renameSearch(id: string, name: string): void {
  write(SEARCHES, savedSearches().map((s) => (s.id === id ? { ...s, name } : s)))
}

type Visits = Record<string, { path: string; n: number; last: number }>

/** Counts a folder being opened. */
export function visitFolder(path: string): void {
  const v = read<Visits>(VISITS, {})
  const k = path.toLowerCase()
  v[k] = { path, n: (v[k]?.n ?? 0) + 1, last: Date.now() }
  // Keep the 300 that matter most.
  const keys = Object.keys(v)
  if (keys.length > 300) for (const old of keys.sort((a, b) => v[a].last - v[b].last).slice(0, keys.length - 300)) delete v[old]
  write(VISITS, v, false)
}

/** Folders opened often, and lately (a visit counts half as much after a week). */
export function frequentFolders(max: number, skip: string[] = []): string[] {
  const v = read<Visits>(VISITS, {})
  const now = Date.now()
  const no = new Set(skip.map((s) => s.toLowerCase()))
  return Object.values(v)
    .filter((x) => x.n >= 2 && !no.has(x.path.toLowerCase()))
    .map((x) => ({ path: x.path, score: x.n * Math.pow(0.5, (now - x.last) / (7 * 86_400_000)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.path)
}

export function forgetVisit(path: string): void {
  const v = read<Visits>(VISITS, {})
  delete v[path.toLowerCase()]
  write(VISITS, v)
}

/** Re-renders when saved searches change (here or in another Vexa window). */
export function useSavedVersion(): number {
  const [v, setV] = useState(0)
  useEffect(() => {
    const bump = (): void => setV((n) => n + 1)
    const onStorage = (e: StorageEvent): void => {
      if (e.key === SEARCHES || e.key === VISITS) bump()
    }
    window.addEventListener(CHANGED, bump)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHANGED, bump)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return v
}
