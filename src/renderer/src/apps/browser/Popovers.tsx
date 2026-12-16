import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Download, File, FolderOpen, Pause, Play, Shield, ShieldOff, Trash2, X } from 'lucide-react'
import { useStore } from '../../store'
import { formatBytes, useDownloads } from './downloadsStore'

/** A toolbar button with a popover. Closes on outside click, Escape, or when focus moves into the web page. */
function PopoverButton(props: {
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
