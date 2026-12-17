import { torLabel, useTorStatus } from './useTor'

/** Shown in a private tab's address bar while private tabs use Tor. */
export function TorBadge() {
  const tor = useTorStatus()
  const text = tor.state === 'ready' ? 'Tor' : tor.state === 'starting' ? `Tor ${tor.progress}%` : 'Tor offline'
  return (
    <span className={`tor-badge ${tor.state}`} title={torLabel(tor)} role="status">
      <span className="tor-dot" />
      {text}
    </span>
  )
}
