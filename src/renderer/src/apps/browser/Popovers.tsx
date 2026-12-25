import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Check, Download, File, FolderOpen, Globe, Layers, LoaderCircle, MoveRight, Network, Pause, Play, Shield, ShieldOff, Trash2, X } from 'lucide-react'
import type { Connection } from '@shared/browser'
import { useStore } from '../../store'
import { useExtensions } from './useExtensions'
import { torLabel, useTorStatus } from './useTor'
import { formatBytes, useDownloads } from './downloadsStore'

/** A toolbar button with a popover. Closes on outside click, Escape, or when focus moves into the web page. */
export function PopoverButton(props: {
  icon: React.ReactNode
  label: string
  className?: string
  badge?: React.ReactNode
  open: boolean
  setOpen(open: boolean): void
  children: React.ReactNode
}) {
  const { icon, label, className, badge, open, setOpen, children } = props
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onBlur = (): void => setOpen(false) // clicking into the page moves focus out of this window's document
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [open, setOpen])

  return (
    <div className="popover-anchor" ref={ref}>
      <button className={`tool-btn ${className ?? ''}${open ? ' pressed' : ''}`} title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon}
        {badge}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  )
}

export function ShieldButton({ url, blocked, onReload }: { url: string; blocked: number; onReload(): void }) {
  const [open, setOpen] = useState(false)
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  let host = ''
  try {
    host = /^https?:/.test(url) ? new URL(url).hostname.replace(/^www\./, '') : ''
  } catch {
    /* no host */
  }
  const allowed = host !== '' && settings.adblockAllow.includes(host)
  const on = settings.adblock && !allowed

  const toggleSite = (): void => {
    update({ adblockAllow: allowed ? settings.adblockAllow.filter((h) => h !== host) : [...settings.adblockAllow, host] })
    setTimeout(onReload, 50)
  }

  return (
    <PopoverButton
      open={open}
      setOpen={setOpen}
      label={on ? `Adblocker: ${blocked} blocked on this page` : 'Adblocker is off for this page'}
      className={on ? 'shield on' : 'shield'}
      icon={on ? <Shield size={16} /> : <ShieldOff size={16} />}
      badge={on && blocked > 0 ? <span className="tool-badge">{blocked > 99 ? '99+' : blocked}</span> : null}
    >
      <div className="popover-head">
        <div className="popover-title">{host || 'This page'}</div>
        <div className="setting-hint">
          {!settings.adblock ? 'The adblocker is turned off in settings.' : on ? `${blocked} ads and trackers blocked on this page.` : 'Ads are allowed on this site.'}
        </div>
      </div>
      {settings.adblock && host && (
        <button className="popover-row" onClick={toggleSite}>
          {allowed ? <Shield size={15} /> : <ShieldOff size={15} />}
          <span>{allowed ? 'Block ads on this site' : 'Allow ads on this site'}</span>
        </button>
      )}
      {!settings.adblock && (
        <button className="popover-row" onClick={() => (update({ adblock: true }), setTimeout(onReload, 50))}>
          <Shield size={15} />
          <span>Turn on the adblocker</span>
        </button>
      )}
    </PopoverButton>
  )
}

const ROADS: { id: Connection; label: string; icon: typeof Globe }[] = [
  { id: 'default', label: 'As in Settings', icon: Globe },
  { id: 'direct', label: 'Directly', icon: MoveRight },
  { id: 'proxy', label: 'Through the proxy', icon: Network },
  { id: 'tor', label: 'Through Tor', icon: Layers }
]

/** How this window reaches the web: as Settings say, directly, through the proxy, or through Tor. */
export function ConnectionButton() {
  const [open, setOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  const connection = useStore((s) => s.connection)
  const setConnection = useStore((s) => s.setConnection)
  const settings = useStore((s) => s.settings)
  const tor = useTorStatus()
  const proxy = settings.proxyHost && settings.proxyPort ? `${settings.proxyScheme.toUpperCase()} ${settings.proxyHost}:${settings.proxyPort}` : ''
  const vpn = useExtensions().find((x) => x.proxy)
  const asSettings = vpn ? `through ${vpn.name}` : settings.proxyMode === 'manual' ? 'your proxy, with its site rules' : settings.proxyMode === 'direct' ? 'no proxy' : "Windows' proxy setting"

  const detail = (id: Connection): string =>
    id === 'default' ? `Now: ${asSettings}` : id === 'direct' ? 'No proxy for any site' : id === 'proxy' ? proxy || 'Not set up yet: opens Settings' : torLabel(tor)

  const choose = async (id: Connection): Promise<void> => {
    // Choosing Tor again tries again when it isn't working.
    if (id === connection && !(id === 'tor' && tor.state !== 'ready')) return setOpen(false)
    if (id === 'proxy' && !proxy) {
      setOpen(false)
      return useStore.getState().setSettingsOpen(true)
    }
    setOpen(false)
    if (id === 'tor') {
      // Tor's own session first: until Tor is connected its pages wait or fail, they never take another road.
      setStarting(true)
      await window.facet.browser.useTor(true).catch(() => undefined)
      setStarting(false)
    }
    setConnection(id)
    if (connection === 'tor' && id !== 'tor') void window.facet.browser.useTor(false)
  }

  const road = ROADS.find((r) => r.id === connection)!
  const Icon = starting ? LoaderCircle : road.icon
  const short: Record<Connection, string> = { default: vpn ? 'VPN' : '', direct: 'Direct', proxy: 'Proxy', tor: 'Tor' }
  const torDown = connection === 'tor' && tor.state !== 'ready'
  const label = starting || (torDown && tor.state === 'starting') ? `Tor ${tor.progress}%` : torDown ? 'Tor offline' : short[connection]
  return (
    <PopoverButton
      open={open}
      setOpen={setOpen}
      label={`This window connects ${connection === 'default' ? 'as Settings say' : road.label.toLowerCase()}`}
      className={`connection${connection !== 'default' || starting ? ` on ${connection}` : ''}`}
      icon={<Icon size={15} className={starting ? 'spin' : undefined} />}
      badge={label ? <span className="connection-label">{label}</span> : null}
    >
      <div className="popover-head">
        <div className="popover-title">This window connects</div>
        <div className="setting-hint">New windows start as Settings say.</div>
      </div>
      {ROADS.map((r) => (
        <button key={r.id} className={`popover-row${r.id === connection ? ' on' : ''}`} onClick={() => void choose(r.id)}>
          <r.icon size={15} />
          <span className="popover-row-text">
            <span>{r.label}</span>
            <span className="setting-hint">{detail(r.id)}</span>
          </span>
          {r.id === connection && <Check size={15} />}
        </button>
      ))}
      <p className="setting-hint popover-foot">Each road keeps its own sign-ins and cookies. A Tor window keeps nothing after it closes.</p>
    </PopoverButton>
  )
}

export function DownloadsButton({ forceOpen, onClosed }: { forceOpen: boolean; onClosed(): void }) {
  const items = useDownloads((s) => s.items)
  const unseen = useDownloads((s) => s.unseen)
  const markSeen = useDownloads((s) => s.markSeen)
  const [open, setOpenState] = useState(false)
  const setOpen = (v: boolean): void => {
    setOpenState(v)
    if (v) markSeen()
    else onClosed()
  }

  useEffect(() => {
    if (forceOpen) setOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceOpen])

  const running = items.filter((d) => d.state === 'progressing')
  if (items.length === 0 && !open) return null

  const totalProgress = running.length
    ? running.reduce((a, d) => a + (d.total ? d.received / d.total : 0), 0) / running.length
    : 0

  return (
    <PopoverButton
      open={open}
      setOpen={setOpen}
      label="Downloads (Ctrl+J)"
      className={unseen ? 'attention' : ''}
      icon={
        running.length ? (
          <span className="progress-ring" style={{ '--p': totalProgress } as React.CSSProperties}>
            <Download size={14} />
          </span>
        ) : (
          <Download size={16} />
        )
      }
    >
      <div className="popover-head">
        <div className="popover-title">Downloads</div>
      </div>
      <div className="download-list">
        {items.length === 0 && <div className="setting-hint popover-empty">No downloads yet.</div>}
        {items.map((d) => {
          const pct = d.total ? Math.round((d.received / d.total) * 100) : 0
          const live = d.state === 'progressing' || d.state === 'paused'
          return (
            <div key={d.id} className="download-row">
              <button className="download-main" disabled={d.state !== 'completed'} onClick={() => window.facet.browser.downloadAction(d.id, 'open')} title={d.path}>
                <File size={18} />
                <span className="download-text">
                  <span className="download-name">{d.filename}</span>
                  <span className="setting-hint">
                    {d.state === 'completed'
                      ? formatBytes(d.received)
                      : d.state === 'cancelled'
                        ? 'Cancelled'
                        : d.state === 'interrupted'
                          ? 'Failed'
                          : `${formatBytes(d.received)}${d.total ? ` of ${formatBytes(d.total)}` : ''}${d.state === 'paused' ? ' · Paused' : ''}`}
                  </span>
                  {live && (
                    <span className="download-bar">
                      <span style={{ width: `${d.total ? pct : 30}%` }} className={d.total ? '' : 'indeterminate'} />
                    </span>
                  )}
                </span>
              </button>
              <span className="download-actions">
                {d.state === 'progressing' && (
                  <button className="icon-btn" aria-label="Pause" title="Pause" onClick={() => window.facet.browser.downloadAction(d.id, 'pause')}>
                    <Pause size={14} />
                  </button>
                )}
                {d.state === 'paused' && (
                  <button className="icon-btn" aria-label="Resume" title="Resume" onClick={() => window.facet.browser.downloadAction(d.id, 'resume')}>
                    <Play size={14} />
                  </button>
                )}
                {live ? (
                  <button className="icon-btn" aria-label="Cancel" title="Cancel" onClick={() => window.facet.browser.downloadAction(d.id, 'cancel')}>
                    <X size={14} />
                  </button>
                ) : (
                  <>
                    {d.state === 'completed' && (
                      <button className="icon-btn" aria-label="Show in folder" title="Show in folder" onClick={() => window.facet.browser.downloadAction(d.id, 'show')}>
                        <FolderOpen size={14} />
                      </button>
                    )}
                    <button className="icon-btn" aria-label="Remove from list" title="Remove from list" onClick={() => window.facet.browser.downloadAction(d.id, 'remove')}>
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </span>
            </div>
          )
        })}
      </div>
    </PopoverButton>
  )
}
