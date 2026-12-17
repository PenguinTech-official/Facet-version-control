import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { useStore } from './store'
import './styles.css'

async function start(): Promise<void> {
  // Both are tiny IPC calls; load them before the first paint so the right theme shows at once.
  const [launch, settings] = await Promise.all([window.facet.getLaunch(), window.facet.getSettings()])
  useStore.getState().init(launch, settings)
  window.facet.onSettingsChanged((s) => useStore.getState().setSettings(s))

  if (launch.app === 'browser') await (await import('./apps/browser/setup')).setupBrowserWindow()

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

start()
