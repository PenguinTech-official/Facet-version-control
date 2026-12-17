import { useEffect, useState } from 'react'
import type { TorStatus } from '@shared/browser'

/** The bundled Tor's live status (connecting progress, ready, error). */
export function useTorStatus(): TorStatus {
  const [status, setStatus] = useState<TorStatus>({ state: 'off', progress: 0 })
  useEffect(() => {
    let live = true
    window.facet.browser.torStatus().then((s) => live && setStatus(s))
    const off = window.facet.browser.onTorStatus(setStatus)
    return () => {
      live = false
      off()
    }
  }, [])
  return status
}

export function torLabel(s: TorStatus): string {
  if (s.state === 'ready') return 'Connected to Tor'
  if (s.state === 'starting') return `Connecting to Tor, ${s.progress}%${s.message ? ` (${s.message})` : ''}`
  if (s.state === 'error') return s.message ?? "Tor isn't working"
  return 'Tor is off'
}
