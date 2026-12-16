import { create } from 'zustand'
import type { DownloadItem } from '@shared/browser'

interface DownloadsState {
  items: DownloadItem[]
  /** Set when a new download starts, so the button can draw attention. */
  unseen: boolean
  markSeen(): void
}

export const useDownloads = create<DownloadsState>((set) => ({
  items: [],
  unseen: false,
  markSeen: () => set({ unseen: false })
}))

let started = false

/** Connects the store to the main process once per window. */
export function startDownloadsSync(): void {
  if (started) return
  started = true
  window.facet.browser.downloads().then((items) => useDownloads.setState({ items }))
  window.facet.browser.onDownloadUpdated((d) => {
    useDownloads.setState((s) => {
      if (d.state === 'removed') return { items: s.items.filter((i) => i.id !== d.id) }
      const exists = s.items.some((i) => i.id === d.id)
      return exists
        ? { items: s.items.map((i) => (i.id === d.id ? (d as DownloadItem) : i)) }
        : { items: [d as DownloadItem, ...s.items], unseen: true }
    })
  })
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}
