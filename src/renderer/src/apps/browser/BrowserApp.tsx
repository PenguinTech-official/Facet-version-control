import { memo, useEffect, useState } from 'react'
import { LoaderCircle, Plus, SquareStack, VenetianMask, X } from 'lucide-react'
import { APPS } from '@shared/types'
import { TitleBar } from '../../components/TitleBar'
import { AppIcon } from '../../components/AppIcon'
import { useAppKeys } from '../../hooks/useShortcuts'
import { useStore, type Tab } from '../../store'
import BrowserModule from './BrowserModule'

function TabIcon({ tab }: { tab: Tab }) {
  if (tab.loading) return <LoaderCircle size={14} className="spin" />
  if (tab.favicon) return <img src={tab.favicon} alt="" width={14} height={14} />
  if (tab.private) return <VenetianMask size={14} color="#A855F7" />
  return <AppIcon app="browser" size={14} />
}

function TabStrip() {
  const tabs = useStore((s) => s.tabs)
  const activeId = useStore((s) => s.activeId)
  const { activate, closeTab, openTab, moveTab } = useStore.getState()
  const [dragId, setDragId] = useState<string | null>(null)

  return (
    <div className="tabstrip" role="tablist" onDoubleClick={(e) => e.target === e.currentTarget && openTab()}>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.id === activeId}
          className={`tab${tab.id === activeId ? ' active' : ''}${dragId === tab.id ? ' dragging' : ''}${tab.private ? ' private' : ''}${tab.asleep ? ' asleep' : ''}`}
          title={tab.private ? `${tab.title} (private)` : tab.asleep ? `${tab.title} (asleep)` : tab.title}
          draggable
          onMouseDown={(e) => e.button === 0 && activate(tab.id)}
          onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
          onDragStart={(e) => {
            setDragId(tab.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(e) => {
            if (!dragId) return
            e.preventDefault()
            moveTab(dragId, tab.id)
          }}
          onDragEnd={() => setDragId(null)}
        >
          <TabIcon tab={tab} />
          <span className="tab-title">{tab.title}</span>
          <button className="tab-close" aria-label={`Close ${tab.title}`} onMouseDown={(e) => e.stopPropagation()} onClick={() => closeTab(tab.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
      <button className="icon-btn new-tab" aria-label="New tab (Ctrl+T)" title="New tab (Ctrl+T)" onClick={() => openTab()}>
        <Plus size={16} />
      </button>
    </div>
  )
}

/** Hidden tabs stay mounted (and laid out) so pages keep running; sleeping tabs unload themselves. */
const TabPane = memo(function TabPane({ tab, active }: { tab: Tab; active: boolean }) {
  return (
    <div className="pane keep-alive" role="tabpanel" hidden={!active}>
      <BrowserModule tabId={tab.id} active={active} />
    </div>
  )
})

export default function BrowserApp() {
  const tabs = useStore((s) => s.tabs)
  const activeId = useStore((s) => s.activeId)
  const activeTitle = tabs.find((t) => t.id === activeId)?.title

  useEffect(() => {
    document.title = activeTitle ? `${activeTitle} — ${APPS.browser.name}` : APPS.browser.name
  }, [activeTitle])

  useAppKeys((e) => {
    const s = useStore.getState()
    const ctrl = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    if (ctrl && !e.shiftKey && key === 't') s.openTab()
    else if (ctrl && e.shiftKey && key === 'n') s.openTab({ private: true })
    else if (ctrl && key === 'w') s.closeTab(s.activeId)
    else if (ctrl && key === 'tab') s.cycle(e.shiftKey ? -1 : 1)
    else if (ctrl && !e.shiftKey && key >= '1' && key <= '9') s.activateIndex(key === '9' ? -1 : Number(key) - 1)
    else return false
    return true
  })

  useEffect(() => {
    const s = useStore.getState()
    s.setAppCommands([
      { id: 'new-tab', label: 'New tab', group: 'Tabs', icon: Plus, shortcut: 'Ctrl T', run: () => useStore.getState().openTab() },
      { id: 'private-tab', label: 'New private tab', group: 'Tabs', icon: VenetianMask, shortcut: 'Ctrl Shift N', run: () => useStore.getState().openTab({ private: true }) },
      { id: 'close-tab', label: 'Close tab', group: 'Tabs', icon: X, shortcut: 'Ctrl W', run: () => useStore.getState().closeTab(useStore.getState().activeId) },
      ...tabs.map((t) => ({
        id: `goto-${t.id}`,
        label: `Go to tab: ${t.title}`,
        group: 'Open tabs',
        icon: t.private ? VenetianMask : SquareStack,
        run: () => useStore.getState().activate(t.id)
      }))
    ])
  }, [tabs])

  return (
    <>
      <TitleBar showName={false}>
        <TabStrip />
      </TitleBar>
      <main className="content">
        {tabs.map((tab) => (
          <TabPane key={tab.id} tab={tab} active={tab.id === activeId} />
        ))}
      </main>
    </>
  )
}
