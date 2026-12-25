import { create } from 'zustand'
import type { Encoding, Eol } from '@shared/editor'

/** One open editor tab. The text itself lives in a Monaco model (see documents.ts). */
export interface EditorTab {
  id: string
  /** null for a new file that hasn't been saved yet. */
  path: string | null
  name: string
  language: string
  encoding: Encoding
  eol: Eol
  dirty: boolean
  /** Modified time of the file on disk when last read or written. */
  mtime: number
  /** Set when the file changed or was deleted on disk while it had unsaved changes here. */
  conflict?: 'changed' | 'deleted'
  /** A comparison from the Git panel instead of a document. */
  diff?: { path: string; abs: string; staged: boolean; from?: string }
}

export type SideView = 'files' | 'search' | 'git' | null

interface EditorState {
  root: string | null
  tabs: EditorTab[]
  activeId: string | null
  side: SideView
  sideWidth: number
  panelOpen: boolean
  panelHeight: number
  preview: boolean
  quickOpen: boolean
  /** Folders expanded in the file tree. */
  expanded: Set<string>

  setRoot(root: string | null): void
  addTab(tab: EditorTab, activate?: boolean): void
  updateTab(id: string, patch: Partial<EditorTab>): void
  removeTab(id: string): void
  activate(id: string | null): void
  moveTab(from: string, to: string): void
  setSide(side: SideView): void
  toggleSide(side: Exclude<SideView, null>): void
  setSideWidth(w: number): void
  setPanel(open: boolean): void
  setPanelHeight(h: number): void
  setPreview(on: boolean): void
  setQuickOpen(on: boolean): void
  toggleExpanded(dir: string, open?: boolean): void
}

export const useEditor = create<EditorState>((set, get) => ({
  root: null,
  tabs: [],
  activeId: null,
  side: 'files',
  sideWidth: 260,
  panelOpen: false,
  panelHeight: 240,
  preview: false,
  quickOpen: false,
  expanded: new Set(),

  setRoot: (root) => set({ root, expanded: new Set(root ? [root] : []) }),
  addTab(tab, activate = true) {
    const s = get()
    const at = s.tabs.findIndex((t) => t.id === s.activeId)
    const tabs = [...s.tabs]
    tabs.splice(at + 1, 0, tab)
    set({ tabs, activeId: activate ? tab.id : s.activeId })
  },
  updateTab: (id, patch) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
  removeTab(id) {
    const s = get()
    const i = s.tabs.findIndex((t) => t.id === id)
    if (i < 0) return
    const tabs = s.tabs.filter((t) => t.id !== id)
    const activeId = s.activeId === id ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : s.activeId
    set({ tabs, activeId })
  },
  activate: (activeId) => set({ activeId }),
  moveTab(from, to) {
    if (from === to) return
    const tabs = [...get().tabs]
    const a = tabs.findIndex((t) => t.id === from)
    const b = tabs.findIndex((t) => t.id === to)
    if (a < 0 || b < 0) return
    const [moved] = tabs.splice(a, 1)
    tabs.splice(b, 0, moved)
    set({ tabs })
  },
  setSide: (side) => set({ side }),
  toggleSide: (side) => set((s) => ({ side: s.side === side ? null : side })),
  setSideWidth: (sideWidth) => set({ sideWidth: Math.max(170, Math.min(600, sideWidth)) }),
  setPanel: (panelOpen) => set({ panelOpen }),
  setPanelHeight: (panelHeight) => set({ panelHeight: Math.max(100, Math.min(window.innerHeight - 200, panelHeight)) }),
  setPreview: (preview) => set({ preview }),
  setQuickOpen: (quickOpen) => set({ quickOpen }),
  toggleExpanded(dir, open) {
    const expanded = new Set(get().expanded)
    const next = open ?? !expanded.has(dir)
    if (next) expanded.add(dir)
    else expanded.delete(dir)
    set({ expanded })
  }
}))
