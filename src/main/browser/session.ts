import type { SavedSession, SavedTab } from '@shared/browser'
import { JsonFile } from '../jsonFile'

/**
 * The tabs and spaces of the last Auralis window, so the next start can continue where you left off.
 * Every window saves (the last one to change wins); only the first window of a start gets it back.
 * Private tabs never reach this file (the renderer leaves them out, and only http(s) addresses are kept).
 */

const MAX_TABS = 300
const COLOR = /^#[0-9a-f]{6}$/i

let current: SavedSession | null = null
let taken = false
const file = new JsonFile('session.json', () => current, 1000)

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const isWeb = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//i.test(v) && v.length < 4096

function clean(input: unknown): SavedSession | null {
  if (!input || typeof input !== 'object') return null
  const v = input as Record<string, unknown>
  const groups = (Array.isArray(v.groups) ? v.groups : [])
    .filter((g): g is Record<string, unknown> => !!g && typeof g === 'object' && typeof g.id === 'string' && /^[\w-]{1,40}$/.test(g.id))
    .slice(0, 50)
    .map((g) => ({
      id: g.id as string,
      name: str(g.name, 60) || 'Space',
      color: typeof g.color === 'string' && COLOR.test(g.color) ? g.color : '#8B7BFF',
      collapsed: g.collapsed === true
    }))
  const ids = new Set(groups.map((g) => g.id))
  const tabs: SavedTab[] = (Array.isArray(v.tabs) ? v.tabs : [])
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object' && isWeb((t as Record<string, unknown>).url))
    .slice(0, MAX_TABS)
    .map((t) => ({
      url: t.url as string,
      title: str(t.title, 300),
      favicon: typeof t.favicon === 'string' && t.favicon.startsWith('data:image/') && t.favicon.length < 200_000 ? t.favicon : undefined,
      pinned: t.pinned === true,
      muted: t.muted === true,
      groupId: typeof t.groupId === 'string' && ids.has(t.groupId) ? t.groupId : undefined
    }))
  const active = Math.min(Math.max(0, Math.floor(Number(v.active) || 0)), Math.max(0, tabs.length - 1))
  return { tabs, groups: groups.filter((g) => tabs.some((t) => t.groupId === g.id)), active }
}

/** The saved session, once per start; later windows open empty. */
export function takeSession(): SavedSession | null {
  if (taken) return null
  taken = true
  const saved = clean(file.read())
  current = saved
  return saved && saved.tabs.length ? saved : null
}

export function saveSession(input: unknown): void {
  const next = clean(input)
  if (!next) return
  taken = true // a window is running: it owns the session now
  current = next
  file.save()
}
