import { memo, useEffect, useState } from 'react'
import { Bookmark, FolderPlus, History, PanelLeft, Pin, Plus, RotateCcw, SquareStack, VenetianMask, Volume2, X } from 'lucide-react'
import { APPS } from '@shared/types'
import { TitleBar } from '../../components/TitleBar'
import { useAppKeys } from '../../hooks/useShortcuts'
import { useStore, type Tab } from '../../store'
import BrowserModule from './BrowserModule'
import { BookmarksPanel, HistoryPanel } from './Library'
import { Rail, type RailPanel } from './Rail'

/** Hidden tabs stay mounted (and laid out) so pages keep running; sleeping tabs unload themselves. */
const TabPane = memo(function TabPane({ tab, active }: { tab: Tab; active: boolean }) {
  return (
    <div className="pane keep-alive" role="tabpanel" hidden={!active}>
      <BrowserModule tabId={tab.id} active={active} />
    </div>
  )
})

/**
 * Auralis: tabs live in a rail on the left (pinned sites, spaces, the rest), the page sits in a rounded card,
 * and the address bar floats at its foot.
 */
export default function BrowserApp() {
  const tabs = useStore((s) => s.tabs)
  const activeId = useStore((s) => s.activeId)
  const active = tabs.find((t) => t.id === activeId)
  const [panel, setPanel] = useState<RailPanel>(null)

  useEffect(() => {
    document.title = active?.title ? `${active.title} — ${APPS.browser.name}` : APPS.browser.name
  }, [active?.title])

  useAppKeys((e) => {
    const s = useStore.getState()
    const ctrl = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    if (ctrl && e.shiftKey && key === 't') s.reopenClosed()
    else if (ctrl && !e.shiftKey && key === 't') s.openTab()
    else if (ctrl && e.shiftKey && key === 'n') s.openTab({ private: true, groupId: undefined })
    else if (ctrl && key === 'w') s.closeTab(s.activeId)
    else if (ctrl && key === 'tab') s.cycle(e.shiftKey ? -1 : 1)
    else if (ctrl && !e.shiftKey && key >= '1' && key <= '9') s.activateIndex(key === '9' ? -1 : Number(key) - 1)
    else if (ctrl && !e.shiftKey && key === 'h') setPanel((p) => (p === 'history' ? null : 'history'))
    else if (ctrl && e.shiftKey && key === 'o') setPanel((p) => (p === 'bookmarks' ? null : 'bookmarks'))
    else if (ctrl && e.shiftKey && key === 'b') s.updateSettings({ browserRailCollapsed: !s.settings.browserRailCollapsed })
    else return false
    return true
  })

  useEffect(() => {
    const s = useStore.getState()
    const st = (): ReturnType<typeof useStore.getState> => useStore.getState()
    s.setAppCommands([
      { id: 'new-tab', label: 'New tab', group: 'Tabs', icon: Plus, shortcut: 'Ctrl T', run: () => st().openTab() },
      { id: 'private-tab', label: 'New private tab', group: 'Tabs', icon: VenetianMask, shortcut: 'Ctrl Shift N', run: () => st().openTab({ private: true, groupId: undefined }) },
      { id: 'reopen-tab', label: 'Reopen closed tab', group: 'Tabs', icon: RotateCcw, shortcut: 'Ctrl Shift T', run: () => st().reopenClosed() },
      { id: 'close-tab', label: 'Close tab', group: 'Tabs', icon: X, shortcut: 'Ctrl W', run: () => st().closeTab(st().activeId) },
      { id: 'pin-tab', label: 'Pin or unpin this tab', group: 'Tabs', icon: Pin, run: () => st().togglePin(st().activeId) },
      { id: 'mute-tab', label: 'Mute or unmute this tab', group: 'Tabs', icon: Volume2, run: () => st().toggleMute(st().activeId) },
      { id: 'new-space', label: 'New space with this tab', group: 'Tabs', icon: FolderPlus, run: () => st().newGroup(st().activeId) },
      { id: 'history', label: 'History', group: 'Browser', icon: History, shortcut: 'Ctrl H', run: () => setPanel('history') },
      { id: 'bookmarks', label: 'Bookmarks', group: 'Browser', icon: Bookmark, shortcut: 'Ctrl Shift O', run: () => setPanel('bookmarks') },
      { id: 'rail', label: 'Show or hide tab names', group: 'Browser', icon: PanelLeft, shortcut: 'Ctrl Shift B', run: () => st().updateSettings({ browserRailCollapsed: !st().settings.browserRailCollapsed }) },
      ...tabs.map((t) => ({
        id: `goto-${t.id}`,
        label: `Go to tab: ${t.title}`,
        group: 'Open tabs',
        icon: t.private ? VenetianMask : SquareStack,
        run: () => st().activate(t.id)
      }))
    ])
  }, [tabs])

  // A page opened from a panel closes it.
  useEffect(() => setPanel((p) => (p ? null : p)), [activeId])

  return (
    <>
      <TitleBar showName={false}>
        <div className="auralis-title" title={active?.current ?? active?.title}>
          {active?.private && <VenetianMask size={13} color="#A855F7" />}
          <span>{active?.title ?? ''}</span>
        </div>
      </TitleBar>
      <div className="auralis">
        <Rail panel={panel} setPanel={setPanel} />
        <main className="content auralis-stage">
          {tabs.map((tab) => (
            <TabPane key={tab.id} tab={tab} active={tab.id === activeId} />
          ))}
          {panel === 'history' && <HistoryPanel onClose={() => setPanel(null)} />}
          {panel === 'bookmarks' && <BookmarksPanel onClose={() => setPanel(null)} />}
        </main>
      </div>
    </>
  )
}
