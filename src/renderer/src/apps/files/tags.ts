import { useEffect, useState } from 'react'

/**
 * Colour tags on files and folders, and starred folders in the sidebar. Kept in this computer's Vexa settings
 * (localStorage), shared live between Vexa windows; moves and renames done in Vexa carry the tag along.
 */

export const TAGS = [
  { id: 'red', name: 'Red', color: '#ef4444' },
  { id: 'orange', name: 'Orange', color: '#f97316' },
  { id: 'yellow', name: 'Yellow', color: '#eab308' },
  { id: 'green', name: 'Green', color: '#22c55e' },
  { id: 'blue', name: 'Blue', color: '#3b82f6' },
  { id: 'purple', name: 'Purple', color: '#a855f7' },
  { id: 'gray', name: 'Gray', color: '#9ca3af' }
] as const
export type TagId = (typeof TAGS)[number]['id']
export const tagInfo = (id: string): (typeof TAGS)[number] | undefined => TAGS.find((t) => t.id === id)

/** The page that lists everything with one tag ("tag:red"). */
export const TAG_PREFIX = 'tag:'
export const isTagPath = (p: string | null | undefined): boolean => !!p && p.startsWith(TAG_PREFIX)

const TAGS_KEY = 'facet.vexa.tags'
const STARRED_KEY = 'facet.vexa.starred'
const CHANGED = 'facet-tags-changed'

type TagMap = Record<string, { path: string; tag: TagId }>

function read<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    return v ?? fallback
  } catch {
    return fallback
  }
}
function write(key: string, v: unknown): void {
  localStorage.setItem(key, JSON.stringify(v))
  window.dispatchEvent(new Event(CHANGED))
}

const tagMap = (): TagMap => read<TagMap>(TAGS_KEY, {})
export const starred = (): string[] => read<string[]>(STARRED_KEY, []).filter((p) => typeof p === 'string')

export function setTag(paths: string[], tag: TagId | null): void {
  const m = tagMap()
  for (const p of paths) {
    if (tag) m[p.toLowerCase()] = { path: p, tag }
    else delete m[p.toLowerCase()]
  }
  write(TAGS_KEY, m)
}

/** Everything with this tag (paths as they were tagged). */
export const taggedWith = (tag: string): string[] => Object.values(tagMap()).filter((x) => x.tag === tag).map((x) => x.path)

/** Tags used, with how many items each. */
export const tagCounts = (): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const x of Object.values(tagMap())) out[x.tag] = (out[x.tag] ?? 0) + 1
  return out
}

/** After a move or rename: tags (and stars) follow the items, and whatever was inside a moved folder. */
export function moveTags(pairs: [string, string][]): void {
  const m = tagMap()
  let changed = false
  for (const [from, to] of pairs) {
    const f = from.toLowerCase()
    for (const [k, v] of Object.entries(m)) {
      if (k === f || k.startsWith(f + '\\') || k.startsWith(f + '/')) {
        delete m[k]
        const p = to + v.path.slice(from.length)
        m[p.toLowerCase()] = { path: p, tag: v.tag }
        changed = true
      }
    }
  }
  if (changed) write(TAGS_KEY, m)
  const stars = starred()
  const moved = stars.map((s) => {
    const hit = pairs.find(([from]) => s.toLowerCase() === from.toLowerCase() || s.toLowerCase().startsWith(from.toLowerCase() + '\\'))
    return hit ? hit[1] + s.slice(hit[0].length) : s
  })
  if (moved.some((s, i) => s !== stars[i])) write(STARRED_KEY, moved)
}

export function toggleStar(p: string): void {
  const s = starred()
  const i = s.findIndex((x) => x.toLowerCase() === p.toLowerCase())
  write(STARRED_KEY, i >= 0 ? s.filter((_, n) => n !== i) : [...s, p])
}
export const isStarred = (p: string): boolean => starred().some((x) => x.toLowerCase() === p.toLowerCase())

/** Re-renders when tags or stars change (here or in another Vexa window). */
export function useTagsVersion(): number {
  const [v, setV] = useState(0)
  useEffect(() => {
    const bump = (): void => setV((n) => n + 1)
    const onStorage = (e: StorageEvent): void => {
      if (e.key === TAGS_KEY || e.key === STARRED_KEY) bump()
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

/** The tag of each path in a list (lookups by lower-case path). */
export function tagLookup(): (p: string) => TagId | undefined {
  const m = tagMap()
  return (p) => m[p.toLowerCase()]?.tag
}
