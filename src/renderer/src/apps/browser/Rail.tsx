import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FolderPlus,
  History,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Trash2,
  Ungroup,
  VenetianMask,
  Volume2,
  VolumeX,
  X,
  XCircle
} from 'lucide-react'
import { AppIcon } from '../../components/AppIcon'
import { Menu, type MenuEntry } from '../../components/Menu'
import { toUrl } from '@shared/browser'
import { SPACE_COLORS, useStore, type Tab, type TabGroup } from '../../store'

export type RailPanel = 'history' | 'bookmarks' | null

function TabIcon({ tab, size = 15 }: { tab: Tab; size?: number }) {
  if (tab.loading) return <LoaderCircle size={size} className="spin" />
  if (tab.favicon) return <img src={tab.favicon} alt="" width={size} height={size} />
  if (tab.private) return <VenetianMask size={size} color="#A855F7" />
  return <AppIcon app="browser" size={size} />
}

interface MenuState {
  x: number
  y: number
  entries: MenuEntry[]
}

/**
 * Auralis' tab rail: pinned sites as icons, spaces (named, colored groups that fold), the other tabs, and the
 * history, bookmarks and downloads buttons. Drag a tab onto another tab, a space or the pinned row to move it.
 */
export function Rail({ panel, setPanel }: { panel: RailPanel; setPanel(p: RailPanel): void }) {
  const tabs = useStore((s) => s.tabs)
  const groups = useStore((s) => s.groups)
  const activeId = useStore((s) => s.activeId)
  const collapsed = useStore((s) => s.settings.browserRailCollapsed)
  const closedCount = useStore((s) => s.closed.length)
  const s = useStore.getState()
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  /** Text or a link dragged over the rail (from a page or another app): dropping it opens a new tab. */
  const [textOver, setTextOver] = useState(false)

  const pinned = tabs.filter((t) => t.pinned)
  const loose = tabs.filter((t) => !t.pinned && !t.groupId)

  const tabMenu = (tab: Tab): MenuEntry[] => [
    { label: 'New tab below', icon: Plus, keys: 'Ctrl T', run: () => (s.activate(tab.id), s.openTab()) },
    { label: 'Duplicate', icon: Copy, run: () => s.duplicate(tab.id) },
    null,
    { label: tab.pinned ? 'Unpin' : 'Pin', icon: tab.pinned ? PinOff : Pin, run: () => s.togglePin(tab.id) },
    { label: tab.muted ? 'Unmute site' : 'Mute site', icon: tab.muted ? Volume2 : VolumeX, run: () => s.toggleMute(tab.id) },
    {
      label: 'Move to space',
      icon: FolderPlus,
      sub: [
        ...groups.map((g) => ({ label: g.name, icon: Bookmark, disabled: tab.groupId === g.id, run: () => s.setTabGroup(tab.id, g.id) })),
        null,
        { label: 'New space', icon: FolderPlus, run: () => setRenaming(s.newGroup(tab.id)) },
        ...(tab.groupId ? [{ label: 'Out of the space', icon: Ungroup, run: () => s.setTabGroup(tab.id, null) }] : [])
      ]
    },
    null,
    { label: 'Close other tabs', icon: XCircle, run: () => s.closeOthers(tab.id) },
    { label: 'Close', icon: X, keys: 'Ctrl W', run: () => s.closeTab(tab.id) }
  ]

  const groupMenu = (g: TabGroup): MenuEntry[] => [
    { label: 'New tab in space', icon: Plus, run: () => s.openTab({ groupId: g.id }) },
    { label: 'Rename', icon: Bookmark, run: () => setRenaming(g.id) },
    {
      label: 'Color',
      icon: Bookmark,
      sub: SPACE_COLORS.map((c) => ({ label: c === g.color ? `${colorName(c)} (now)` : colorName(c), run: () => s.updateGroup(g.id, { color: c }) }))
    },
    null,
    { label: 'Ungroup (keep the tabs)', icon: Ungroup, run: () => s.ungroup(g.id) },
    { label: 'Close space and its tabs', icon: Trash2, danger: true, run: () => s.closeGroup(g.id) }
  ]

  const openMenu = (e: React.MouseEvent, entries: MenuEntry[]): void => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, entries })
  }

  const dragProps = (target: string, drop: () => void) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragId) return
      e.preventDefault()
      setDropOn(target)
    },
    onDragLeave: () => setDropOn((d) => (d === target ? null : d)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setDropOn(null)
      if (dragId) drop()
    }
  })

  const row = (tab: Tab) => (
    <div
      key={tab.id}
      role="tab"
      aria-selected={tab.id === activeId}
      className={`rail-tab${tab.id === activeId ? ' active' : ''}${dragId === tab.id ? ' dragging' : ''}${tab.private ? ' private' : ''}${tab.asleep ? ' asleep' : ''}`}
      title={collapsed ? tab.title : tab.current ?? tab.url ?? tab.title}
      draggable
      onMouseDown={(e) => e.button === 0 && s.activate(tab.id)}
      onAuxClick={(e) => e.button === 1 && s.closeTab(tab.id)}
      onContextMenu={(e) => openMenu(e, tabMenu(tab))}
      onDragStart={(e) => {
        setDragId(tab.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(e) => {
        if (!dragId || dragId === tab.id) return
        e.preventDefault()
        s.moveTab(dragId, tab.id)
      }}
      onDragEnd={() => {
        setDragId(null)
        setDropOn(null)
      }}
    >
      <span className="rail-tab-icon">
        <TabIcon tab={tab} />
      </span>
      {!collapsed && <span className="rail-tab-title">{tab.title}</span>}
      {(tab.audible || tab.muted) && (
        <button
          className={`rail-tab-sound${tab.muted ? ' muted' : ''}`}
          aria-label={tab.muted ? `Unmute ${tab.title}` : `Mute ${tab.title}`}
          title={tab.muted ? 'Unmute' : 'Mute'}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => s.toggleMute(tab.id)}
        >
          {tab.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </button>
      )}
      {/* Collapsed: a small badge on the icon's corner, shown on hover. */}
      <button className="rail-tab-close" aria-label={`Close ${tab.title}`} title="Close (Ctrl+W)" onMouseDown={(e) => e.stopPropagation()} onClick={() => s.closeTab(tab.id)}>
        <X size={collapsed ? 10 : 13} />
      </button>
    </div>
  )

  return (
    <nav className={`rail${collapsed ? ' collapsed' : ''}`} aria-label="Tabs">
      <div className="rail-head">
        <button
          className="icon-btn"
          title={collapsed ? 'Show tab names' : 'Icons only'}
          aria-label={collapsed ? 'Expand the tab rail' : 'Collapse the tab rail'}
          onClick={() => s.updateSettings({ browserRailCollapsed: !collapsed })}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
        {!collapsed && <span className="rail-count">{tabs.length === 1 ? '1 tab' : `${tabs.length} tabs`}</span>}
      </div>

      <div
        className={`rail-scroll${textOver ? ' drop-text' : ''}`}
        role="tablist"
        aria-orientation="vertical"
        onDoubleClick={(e) => e.target === e.currentTarget && s.openTab()}
        onDragOver={(e) => {
          if (dragId || !(e.dataTransfer.types.includes('text/plain') || e.dataTransfer.types.includes('text/uri-list'))) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setTextOver(true)
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setTextOver(false)}
        onDrop={(e) => {
          setTextOver(false)
          if (dragId) return
          const link = e.dataTransfer.getData('text/uri-list').split(/\r?\n/).find((l) => l && !l.startsWith('#'))
          const text = (link || e.dataTransfer.getData('text/plain')).trim().slice(0, 2000)
          if (!text) return
          e.preventDefault()
          // A link opens; other text is searched with your search engine.
          s.openTab({ url: toUrl(text, s.settings.searchEngine), groupId: undefined })
        }}
      >
        {textOver && <div className="rail-drop-hint">{collapsed ? <Plus size={15} /> : 'Drop to search in a new tab'}</div>}
        <div
          className={`rail-pinned${pinned.length ? '' : ' empty'}${dropOn === 'pinned' ? ' drop' : ''}`}
          {...dragProps('pinned', () => !tabs.find((t) => t.id === dragId)?.pinned && s.togglePin(dragId!))}
        >
          {pinned.map((tab) => (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === activeId}
              className={`rail-pin${tab.id === activeId ? ' active' : ''}${tab.asleep ? ' asleep' : ''}`}
              title={tab.title}
              draggable
              onMouseDown={(e) => e.button === 0 && s.activate(tab.id)}
              onAuxClick={(e) => e.button === 1 && s.closeTab(tab.id)}
              onContextMenu={(e) => openMenu(e, tabMenu(tab))}
              onDragStart={() => setDragId(tab.id)}
              onDragOver={(e) => {
                if (!dragId || dragId === tab.id) return
                e.preventDefault()
                s.moveTab(dragId, tab.id)
              }}
              onDragEnd={() => {
                setDragId(null)
                setDropOn(null)
              }}
            >
              <TabIcon tab={tab} size={16} />
              {tab.audible && !tab.muted && <span className="rail-pin-sound" />}
            </div>
          ))}
          {!pinned.length && dragId && !collapsed && <span className="rail-hint">Drop here to pin</span>}
        </div>

        {groups.map((g) => {
          const inside = tabs.filter((t) => !t.pinned && t.groupId === g.id)
          return (
            <section key={g.id} className="rail-space" style={{ '--space': g.color } as React.CSSProperties}>
              <div
                className={`rail-space-head${dropOn === g.id ? ' drop' : ''}`}
                onClick={() => renaming !== g.id && s.updateGroup(g.id, { collapsed: !g.collapsed })}
                onDoubleClick={() => setRenaming(g.id)}
                onContextMenu={(e) => openMenu(e, groupMenu(g))}
                title={collapsed ? `${g.name} (${inside.length})` : undefined}
                {...dragProps(g.id, () => s.setTabGroup(dragId!, g.id))}
              >
                <span className="rail-space-dot" />
                {!collapsed &&
                  (renaming === g.id ? (
                    <RenameInput value={g.name} onDone={(name) => (name && s.updateGroup(g.id, { name }), setRenaming(null))} />
                  ) : (
                    <>
                      <span className="rail-space-name">{g.name}</span>
                      <span className="rail-space-count">{inside.length}</span>
                      {g.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      <button
                        className="rail-space-add"
                        aria-label={`New tab in ${g.name}`}
                        title="New tab in this space"
                        onClick={(e) => {
                          e.stopPropagation()
                          s.openTab({ groupId: g.id })
                        }}
                      >
                        <Plus size={13} />
                      </button>
                    </>
                  ))}
              </div>
              {!g.collapsed && inside.map(row)}
            </section>
          )
        })}

        {groups.length > 0 && (
          <div className={`rail-loose-head${dropOn === 'loose' ? ' drop' : ''}`} {...dragProps('loose', () => s.setTabGroup(dragId!, null))}>
            {!collapsed && 'Tabs'}
          </div>
        )}
        {loose.map(row)}
        <button className="rail-new-space rail-new-tab" title="New tab (Ctrl+T)" aria-label="New tab" onClick={() => s.openTab()}>
          <Plus size={collapsed ? 16 : 14} /> {!collapsed && 'New tab'}
        </button>

        {!collapsed && (
          <button className="rail-new-space" onClick={() => setRenaming(s.newGroup(tabs.find((t) => t.id === activeId)?.pinned ? undefined : activeId))}>
            <FolderPlus size={14} /> New space
          </button>
        )}
      </div>

      <div className="rail-foot">
        <button className={`icon-btn${panel === 'history' ? ' pressed' : ''}`} title="History (Ctrl+H)" aria-label="History" aria-pressed={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')}>
          <History size={16} />
        </button>
        <button className={`icon-btn${panel === 'bookmarks' ? ' pressed' : ''}`} title="Bookmarks (Ctrl+Shift+O)" aria-label="Bookmarks" aria-pressed={panel === 'bookmarks'} onClick={() => setPanel(panel === 'bookmarks' ? null : 'bookmarks')}>
          <Bookmark size={16} />
        </button>
        <button
          className="icon-btn"
          title="Downloads (Ctrl+J)"
          aria-label="Downloads"
          onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true }))}
        >
          <Download size={16} />
        </button>
        <button className="icon-btn" title="Reopen closed tab (Ctrl+Shift+T)" aria-label="Reopen closed tab" disabled={!closedCount} onClick={() => s.reopenClosed()}>
          <RotateCcw size={16} />
        </button>
        <button className="icon-btn" title="New private window (Ctrl+Shift+N)" aria-label="New private window" onClick={() => window.facet.openWindow('private')}>
          <VenetianMask size={16} />
        </button>
      </div>

      {menu && <Menu entries={menu.entries} x={menu.x} y={menu.y} onClose={() => setMenu(null)} label="Tab menu" />}
    </nav>
  )
}

function RenameInput({ value, onDone }: { value: string; onDone(name: string | null): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(value)
  useEffect(() => ref.current?.select(), [])
  return (
    <input
      ref={ref}
      className="rail-rename"
      value={text}
      maxLength={60}
      aria-label="Space name"
      onChange={(e) => setText(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => onDone(text.trim() || null)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') onDone(text.trim() || null)
        if (e.key === 'Escape') onDone(null)
      }}
    />
  )
}

const NAMES: Record<string, string> = {
  '#8B7BFF': 'Violet',
  '#22C3A6': 'Teal',
  '#F59E0B': 'Amber',
  '#F43F5E': 'Rose',
  '#0EA5E9': 'Sky',
  '#EC4899': 'Pink',
  '#84CC16': 'Lime'
}
const colorName = (c: string): string => NAMES[c] ?? c
