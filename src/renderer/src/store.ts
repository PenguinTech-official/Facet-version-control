import { create } from 'zustand'
import type { LucideIcon } from 'lucide-react'
import { DEFAULT_SETTINGS, type LaunchInfo, type Settings } from '@shared/types'

/** A browser tab (only the Browser app has tabs). */
export interface Tab {
  id: string
  title: string
  /** Last time the tab was shown. */
  lastActive: number
  favicon?: string
  loading?: boolean
  /** Private (nothing saved) and the address to open first. */
  private?: boolean
  url?: string
  /** Unloaded to save memory. */
  asleep?: boolean
}

export interface OpenOptions {
  background?: boolean
  url?: string
  private?: boolean
}

export interface Command {
  id: string
  label: string
  group: string
  icon: LucideIcon
  shortcut?: string
  run(): void
}

interface State {
  launch: LaunchInfo
  settings: Settings
  paletteOpen: boolean
  settingsOpen: boolean
  /** Commands the current app adds to the palette. */
  appCommands: Command[]

  tabs: Tab[]
  activeId: string

  init(launch: LaunchInfo, settings: Settings): void
  setPalette(open: boolean): void
  setSettingsOpen(open: boolean): void
  setAppCommands(cmds: Command[]): void
  setSettings(s: Settings): void
  updateSettings(patch: Partial<Settings>): void

  openTab(opts?: OpenOptions): void
  closeTab(id: string): void
  activate(id: string): void
  cycle(step: 1 | -1): void
  activateIndex(index: number): void
  moveTab(fromId: string, toId: string): void
  setTabMeta(id: string, meta: Partial<Pick<Tab, 'title' | 'favicon' | 'loading' | 'asleep'>>): void
}

let counter = 0
const newTab = (opts?: OpenOptions): Tab => ({
  id: `t${++counter}`,
  lastActive: Date.now(),
  private: opts?.private === true,
  url: opts?.url,
  title: opts?.url ? opts.url.replace(/^https?:\/\/(www\.)?/, '') : opts?.private ? 'Private tab' : 'New tab'
})

export const useStore = create<State>((set, get) => ({
  launch: { app: 'browser', files: [], platform: 'win32', version: '0.0.0' },
  settings: DEFAULT_SETTINGS,
  paletteOpen: false,
  settingsOpen: false,
  appCommands: [],
  tabs: [],
  activeId: '',

  init(launch, settings) {
    set({ launch, settings })
    if (launch.app === 'browser') {
      const first = newTab()
      set({ tabs: [first], activeId: first.id })
    }
  },

  setPalette: (paletteOpen) => set({ paletteOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setAppCommands: (appCommands) => set({ appCommands }),
  setSettings: (settings) => set({ settings }),
  updateSettings(patch) {
    set((s) => ({ settings: { ...s.settings, ...patch } })) // instant UI; main process confirms
    window.facet.setSettings(patch).then((settings) => set({ settings }))
  },

  openTab(opts) {
    const s = get()
    const tab = newTab(opts)
    const index = s.tabs.findIndex((t) => t.id === s.activeId)
    const tabs = [...s.tabs]
    tabs.splice(index + 1, 0, tab)
    set({ tabs, activeId: opts?.background ? s.activeId : tab.id })
  },

  closeTab(id) {
    const s = get()
    if (!s.tabs.some((t) => t.id === id)) return
    const tabs = s.tabs.filter((t) => t.id !== id)
    if (tabs.length === 0) {
      // Same as other browsers: closing the last tab closes the window.
      window.facet.windowControl('close')
      return
    }
    let activeId = s.activeId
    if (id === s.activeId) activeId = [...tabs].sort((a, b) => b.lastActive - a.lastActive)[0].id // back to the most recent tab
    set({ tabs, activeId })
  },

  activate(id) {
    set((s) => ({ activeId: id, tabs: s.tabs.map((t) => (t.id === id ? { ...t, lastActive: Date.now() } : t)) }))
  },

  cycle(step) {
    const { tabs, activeId } = get()
    if (!tabs.length) return
    const i = tabs.findIndex((t) => t.id === activeId)
    get().activate(tabs[(i + step + tabs.length) % tabs.length].id)
  },

  activateIndex(index) {
    const { tabs } = get()
    const tab = index < 0 ? tabs[tabs.length - 1] : tabs[index]
    if (tab) get().activate(tab.id)
  },

  moveTab(fromId, toId) {
    if (fromId === toId) return
    const tabs = [...get().tabs]
    const from = tabs.findIndex((t) => t.id === fromId)
    const to = tabs.findIndex((t) => t.id === toId)
    if (from < 0 || to < 0) return
    const [moved] = tabs.splice(from, 1)
    tabs.splice(to, 0, moved)
    set({ tabs })
  },

  setTabMeta(id, meta) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...meta } : t)) }))
  }
}))
