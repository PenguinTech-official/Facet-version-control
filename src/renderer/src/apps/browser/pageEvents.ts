import { create } from 'zustand'
import type { Bookmark, PermissionRequest } from '@shared/browser'

/** Per-page events from the main process, keyed by the page's webContents id. */
interface PageEventsState {
  blocked: Record<number, number>
  permissions: PermissionRequest[]
  answer(id: number, allowed: boolean): void
}

export const usePageEvents = create<PageEventsState>((set) => ({
  blocked: {},
  permissions: [],
  answer(id, allowed) {
    window.facet.browser.answerPermission(id, allowed)
    set((s) => ({ permissions: s.permissions.filter((p) => p.id !== id) }))
  }
}))

let started = false

export function startPageEventsSync(): void {
  if (started) return
  started = true
  window.facet.browser.onBlockedCount(({ webContentsId, count }) =>
    usePageEvents.setState((s) => ({ blocked: { ...s.blocked, [webContentsId]: count } }))
  )
  window.facet.browser.onPermissionRequest((req) => usePageEvents.setState((s) => ({ permissions: [...s.permissions, req] })))
  window.facet.browser.bookmarks().then((bookmarks) => useBookmarks.setState({ bookmarks }))
  window.facet.browser.onBookmarksChanged((bookmarks) => useBookmarks.setState({ bookmarks }))
}

/** Bookmarks, shared by every browser tab in this window. */
export const useBookmarks = create<{ bookmarks: Bookmark[] }>(() => ({ bookmarks: [] }))
