import { create } from 'zustand'
import type { LucideIcon } from 'lucide-react'
import { DEFAULT_SETTINGS, type LaunchInfo, type Settings } from '@shared/types'
import type { Connection } from '@shared/browser'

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
  /** The address the page is showing now (for the saved session). */
  current?: string
  /** Pinned: shown as an icon at the top of the rail. */
  pinned?: boolean
  /** Sound is muted / the page is playing sound. */
  muted?: boolean
  audible?: boolean
  /** The space (tab group) the tab is in. */
  groupId?: string
}

/** A space: a named, colored group of tabs in the rail. */
export interface TabGroup {
  id: string
  name: string
  color: string
  collapsed?: boolean
}

/** A closed tab, for Ctrl Shift T. */
export interface ClosedTab {
  url: string
  title: string
  favicon?: string
  groupId?: string
  pinned?: boolean
}

export const SPACE_COLORS = ['#8B7BFF', '#22C3A6', '#F59E0B', '#F43F5E', '#0EA5E9', '#EC4899', '#84CC16']

export interface OpenOptions {
  background?: boolean
  url?: string
  private?: boolean
  groupId?: string
  pinned?: boolean
  muted?: boolean
  title?: string
  favicon?: string
  /** Opens unloaded (restored tabs load when first shown). */
  asleep?: boolean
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
  groups: TabGroup[]
  /** Auralis: a private window, where every tab is private. */
  privateWindow: boolean
  /** Auralis: how this window's normal tabs reach the web. */
  connection: Connection
  setConnection(c: Connection): void
  closed: ClosedTab[]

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
  setTabMeta(id: string, meta: Partial<Pick<Tab, 'title' | 'favicon' | 'loading' | 'asleep' | 'current' | 'audible'>>): void
  togglePin(id: string): void
  toggleMute(id: string): void
  /** Moves a tab into a space (null: out of any space). */
  setTabGroup(id: string, groupId: string | null): void
  /** Makes a space, optionally with a tab in it; returns its id. */
  newGroup(tabId?: string, name?: string): string
  updateGroup(id: string, patch: Partial<Omit<TabGroup, 'id'>>): void
  /** Keeps the tabs, removes the space. */
  ungroup(id: string): void
  closeGroup(id: string): void
  closeOthers(id: string): void
  duplicate(id: string): void
  reopenClosed(): void
  /** Replaces the tabs with a saved session. */
  restore(tabs: OpenOptions[], groups: TabGroup[], activeIndex: number): void
}

let counter = 0
const newTab = (opts?: OpenOptions): Tab => ({
  id: `t${++counter}`,
  lastActive: Date.now(),
  private: opts?.private === true,
  url: opts?.url,
  current: opts?.url,
  groupId: opts?.groupId,
  pinned: opts?.pinned,
  muted: opts?.muted,
  favicon: opts?.favicon,
  asleep: opts?.asleep,
  title: opts?.title || (opts?.url ? opts.url.replace(/^https?:\/\/(www\.)?/, '') : opts?.private ? 'Private tab' : 'New tab')
})

/**
 * Keeps the tab list in the order the rail shows it (pinned, then each space, then the rest), so Ctrl 1–9,
 * Ctrl Tab and the rail agree. A tab whose space is gone leaves it.
 */
function ordered(tabs: Tab[], groups: TabGroup[]): Tab[] {
  const ids = new Set(groups.map((g) => g.id))
  const clean = tabs.map((t) => (t.groupId && (!ids.has(t.groupId) || t.pinned) ? { ...t, groupId: undefined } : t))
  return [
    ...clean.filter((t) => t.pinned),
    ...groups.flatMap((g) => clean.filter((t) => !t.pinned && t.groupId === g.id)),
    ...clean.filter((t) => !t.pinned && !t.groupId)
  ]
}

let groupCounter = 0

export const useStore = create<State>((set, get) => ({
  launch: { app: 'browser', files: [], platform: 'win32', version: '0.0.0' },
  settings: DEFAULT_SETTINGS,
  paletteOpen: false,
  settingsOpen: false,
  appCommands: [],
  tabs: [],
  groups: [],
  closed: [],
  activeId: '',
  privateWindow: false,
  connection: 'default',
  setConnection: (connection) => set({ connection }),

  init(launch, settings) {
    set({ launch, settings })
    if (launch.app === 'browser') {
      const privateWindow = launch.view === 'private'
      const first = newTab({ private: privateWindow })
      set({ tabs: [first], activeId: first.id, privateWindow })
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
    const current = s.tabs.find((t) => t.id === s.activeId)
    // A new tab opens next to the current one, in its space (not pinned) unless told otherwise.
    const groupId = opts && 'groupId' in opts ? opts.groupId : current && !current.pinned ? current.groupId : undefined
    const tab = newTab({ ...opts, groupId, private: s.privateWindow || opts?.private })
    const index = s.tabs.findIndex((t) => t.id === s.activeId)
    const tabs = [...s.tabs]
    tabs.splice(index + 1, 0, tab)
    set({ tabs: ordered(tabs, s.groups), activeId: opts?.background ? s.activeId : tab.id })
  },

  closeTab(id) {
    const s = get()
    const gone = s.tabs.find((t) => t.id === id)
    if (!gone) return
    const url = gone.current ?? gone.url
    if (!gone.private && url && /^https?:/.test(url)) {
      set({ closed: [{ url, title: gone.title, favicon: gone.favicon, groupId: gone.groupId, pinned: gone.pinned }, ...s.closed].slice(0, 25) })
    }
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
    // Dropped on a tab: it takes that tab's place, in its row (pinned) or space.
    const target = tabs[to]
    const [moved] = tabs.splice(from, 1)
    tabs.splice(to, 0, { ...moved, pinned: target.pinned, groupId: target.groupId })
    set({ tabs: ordered(tabs, get().groups) })
  },

  setTabMeta(id, meta) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...meta } : t)) }))
  },

  togglePin(id) {
    set((s) => ({ tabs: ordered(s.tabs.map((t) => (t.id === id ? { ...t, pinned: !t.pinned, groupId: undefined } : t)), s.groups) }))
  },

  toggleMute(id) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, muted: !t.muted } : t)) }))
  },

  setTabGroup(id, groupId) {
    set((s) => ({ tabs: ordered(s.tabs.map((t) => (t.id === id ? { ...t, groupId: groupId ?? undefined, pinned: false } : t)), s.groups) }))
  },

  newGroup(tabId, name) {
    const s = get()
    const id = `g${Date.now().toString(36)}${++groupCounter}`
    const used = new Set(s.groups.map((g) => g.color))
    const color = SPACE_COLORS.find((c) => !used.has(c)) ?? SPACE_COLORS[s.groups.length % SPACE_COLORS.length]
    const groups = [...s.groups, { id, name: name ?? `Space ${s.groups.length + 1}`, color }]
    const tabs = tabId ? s.tabs.map((t) => (t.id === tabId ? { ...t, groupId: id, pinned: false } : t)) : s.tabs
    set({ groups, tabs: ordered(tabs, groups) })
    return id
  },

  updateGroup(id, patch) {
    set((s) => ({ groups: s.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)) }))
  },

  ungroup(id) {
    set((s) => {
      const groups = s.groups.filter((g) => g.id !== id)
      return { groups, tabs: ordered(s.tabs, groups) }
    })
  },

  closeGroup(id) {
    const s = get()
    const ids = s.tabs.filter((t) => t.groupId === id).map((t) => t.id)
    // Keep the window: if the space holds every tab, leave a new tab outside it.
    if (ids.length === s.tabs.length) get().openTab({ groupId: undefined })
    for (const t of ids) get().closeTab(t)
    get().ungroup(id)
  },

  closeOthers(id) {
    for (const t of get().tabs) if (t.id !== id && !t.pinned) get().closeTab(t.id)
    get().activate(id)
  },

  duplicate(id) {
    const t = get().tabs.find((x) => x.id === id)
    if (!t) return
    get().activate(id)
    get().openTab({ url: t.current ?? t.url, private: t.private, groupId: t.groupId, title: t.title, favicon: t.favicon })
  },

  reopenClosed() {
    const [last, ...rest] = get().closed
    if (!last) return
    set({ closed: rest })
    const groupId = last.groupId && get().groups.some((g) => g.id === last.groupId) ? last.groupId : undefined
    get().openTab({ url: last.url, title: last.title, favicon: last.favicon, groupId, pinned: last.pinned })
  },

  restore(saved, groups, activeIndex) {
    if (!saved.length) return
    const tabs = saved.map((o, i) => newTab({ ...o, asleep: i !== activeIndex }))
    const list = ordered(tabs, groups)
    const active = tabs[activeIndex] ?? list[0]
    set({ groups, tabs: list, activeId: active.id })
  }
}))
