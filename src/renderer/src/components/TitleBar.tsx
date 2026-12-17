import type React from 'react'
import { Command, Settings as SettingsIcon } from 'lucide-react'
import { APPS } from '@shared/types'
import { useStore } from '../store'
import { AppIcon } from './AppIcon'

/**
 * The window's top bar. Apps put their own content in the middle (the browser its tabs,
 * the player the file name). The area is draggable except for controls.
 */
/** `actions`: the palette and settings buttons (the Hub's settings window has neither). */
export function TitleBar({ children, showName = true, actions = true }: { children?: React.ReactNode; showName?: boolean; actions?: boolean }) {
  const launch = useStore((s) => s.launch)
  const setPalette = useStore((s) => s.setPalette)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)

  return (
    <header className={`titlebar platform-${launch.platform}`}>
      <div className="titlebar-brand">
        <AppIcon app={launch.app} size={18} />
        {showName && <span className="titlebar-app">{APPS[launch.app].name}</span>}
      </div>
      <div className="titlebar-middle">{children}</div>
      {actions && (
        <div className="titlebar-actions">
          <button className="icon-btn" onClick={() => setPalette(true)} title="Command palette (Ctrl+K)" aria-label="Command palette">
            <Command size={15} />
          </button>
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} title="Settings (Ctrl+,)" aria-label="Settings">
            <SettingsIcon size={15} />
          </button>
        </div>
      )}
    </header>
  )
}
