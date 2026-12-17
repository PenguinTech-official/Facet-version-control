import { lazy, Suspense, useEffect } from 'react'
import { APPS, type AppId } from '@shared/types'
import { CommandPalette } from './components/CommandPalette'
import { UpdatePrompt } from './components/UpdatePrompt'
import { SettingsOverlay } from './pages/SettingsPage'
import { useShortcuts } from './hooks/useShortcuts'
import { useTheme } from './hooks/useTheme'
import { useStore } from './store'

/** Each app's UI is its own chunk: a window only loads the app it runs. */
const APP_UI: Record<AppId, React.LazyExoticComponent<() => React.JSX.Element>> = {
  browser: lazy(() => import('./apps/browser/BrowserApp')),
  player: lazy(() => import('./apps/player/PlayerApp')),
  files: lazy(() => import('./apps/files/FilesApp')),
  editor: lazy(() => import('./apps/editor/EditorApp')),
  images: lazy(() => import('./apps/images/ImagesApp')),
  pdf: lazy(() => import('./apps/pdf/PdfApp')),
  archiver: lazy(() => import('./apps/archiver/ArchiverApp')),
  music: lazy(() => import('./apps/music/MusicApp')),
  mail: lazy(() => import('./apps/mail/MailApp')),
  hub: lazy(() => import('./apps/hub/HubApp'))
}

export function App() {
  useTheme()
  useShortcuts()
  const app = useStore((s) => s.launch.app)
  const UI = APP_UI[app]

  useEffect(() => {
    document.title = APPS[app].name
  }, [app])

  // The Hub's flyout and settings window are pages of their own (no palette, no settings panel over them).
  if (app === 'hub') {
    return (
      <div className="app app-hub">
        <Suspense fallback={null}>
          <UI />
        </Suspense>
      </div>
    )
  }

  return (
    <div className={`app app-${app}`}>
      <Suspense fallback={<div className="pane-loading" aria-label="Loading" />}>
        <UI />
      </Suspense>
      <SettingsOverlay />
      <CommandPalette />
      <UpdatePrompt />
    </div>
  )
}
