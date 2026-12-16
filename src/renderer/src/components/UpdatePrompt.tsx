import { useEffect, useState } from 'react'
import { Download, Loader2, RotateCw, Sparkles, X } from 'lucide-react'
import type { UpdateState } from '@shared/updates'

/** The update's state, kept current. */
export function useUpdates(): UpdateState | null {
  const [s, setS] = useState<UpdateState | null>(null)
  useEffect(() => {
    void window.facet.updates.state().then(setS)
    return window.facet.updates.onChanged(setS)
  }, [])
  return s
}

/**
 * "Facet x.y.z is available": what's new, then Download and install, Later or Skip this version. Nothing is
 * downloaded before the person says so. While downloading it shows progress; when ready, Restart and install.
 */
export function UpdatePrompt() {
  const s = useUpdates()
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    if (s?.status === 'available' || s?.status === 'ready') setHidden(false)
  }, [s?.status, s?.version])
  if (!s?.prompt || hidden || !['available', 'downloading', 'ready', 'error'].includes(s.status)) return null
  const lines = (s.notes ?? '').split('\n').filter((l) => l.trim())

  return (
    <div className="update-prompt" role="dialog" aria-label={`Facet ${s.version ?? ''} update`}>
      <div className="update-head">
        <Sparkles size={16} aria-hidden />
        <strong>{s.status === 'ready' ? `Facet ${s.version} is ready` : s.status === 'error' ? "The update didn't finish" : `Facet ${s.version} is available`}</strong>
        <button className="icon-btn" onClick={() => setHidden(true)} aria-label="Close" title="Close (it stays in Settings)">
          <X size={14} />
        </button>
      </div>
      {s.status === 'error' ? (
        <p className="update-error">{s.error}</p>
      ) : (
        <>
          <p className="update-sub">You have {s.current}.{s.status === 'ready' ? ' Facet apps that are open close while it installs, then this one starts again.' : ''}</p>
          {lines.length > 0 && s.status !== 'ready' && (
            <div className="update-notes" aria-label="What's new">
              {lines.slice(0, 40).map((l, i) => (
                <p key={i}>{l}</p>
              ))}
            </div>
          )}
        </>
      )}
      {s.status === 'downloading' && (
        <div className="update-progress" role="progressbar" aria-valuenow={s.percent ?? 0} aria-valuemin={0} aria-valuemax={100}>
          <span className="job-bar">
            <span style={{ width: `${s.percent ?? 0}%`, background: 'var(--accent)' }} />
          </span>
          <span className="update-sub">Downloading… {s.percent ?? 0}%</span>
        </div>
      )}
      <div className="update-actions">
        {s.status === 'available' && (
          <>
            <button className="btn primary" onClick={() => void window.facet.updates.download()}>
              <Download size={14} /> Download and install
            </button>
            <button className="btn" onClick={() => void window.facet.updates.later()}>
              Later
            </button>
            <button className="link-btn" onClick={() => void window.facet.updates.skip()}>
              Skip this version
            </button>
          </>
        )}
        {s.status === 'ready' && (
          <>
            <button className="btn primary" onClick={() => void window.facet.updates.install()}>
              <RotateCw size={14} /> Restart and install
            </button>
            <button className="btn" onClick={() => setHidden(true)}>
              When I close Facet
            </button>
          </>
        )}
        {s.status === 'downloading' && (
          <span className="update-sub">
            <Loader2 size={13} className="spin" /> You can keep working.
          </span>
        )}
        {s.status === 'error' && (
          <>
            {s.version && (
              <button className="btn primary" onClick={() => void window.facet.updates.download()}>
                Try again
              </button>
            )}
            <button className="btn" onClick={() => setHidden(true)}>
              Close
            </button>
          </>
        )}
      </div>
    </div>
  )
}

const ago = (ms: number): string => {
  const m = Math.round((Date.now() - ms) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}

/** The Updates row in Settings: version, state, and Check for updates. */
export function UpdateSettings() {
  const s = useUpdates()
  if (!s) return null
  const text =
    s.status === 'checking'
      ? 'Checking…'
      : s.status === 'none'
        ? `Facet ${s.current} is the newest version${s.checked ? ` (checked ${ago(s.checked)})` : ''}.`
        : s.status === 'available'
          ? `Facet ${s.version} is available.`
          : s.status === 'downloading'
            ? `Downloading Facet ${s.version}… ${s.percent ?? 0}%`
            : s.status === 'ready'
              ? `Facet ${s.version} is ready to install.`
              : s.status === 'error'
                ? (s.error ?? "Couldn't check.")
                : s.status === 'dev'
                  ? 'Updates work in the installed app, not in a development build.'
                  : `Facet ${s.current}. Facet looks for updates by itself and asks before downloading.`
  return (
    <div className="setting-row">
      <div className="setting-text">
        <div className="setting-label">Updates</div>
        <div className={`setting-hint${s.status === 'error' ? ' error' : ''}`}>{text}</div>
      </div>
      <div className="setting-control">
        {s.status === 'available' ? (
          <button className="btn primary" onClick={() => void window.facet.updates.download()}>
            <Download size={14} /> Download and install
          </button>
        ) : s.status === 'ready' ? (
          <button className="btn primary" onClick={() => void window.facet.updates.install()}>
            <RotateCw size={14} /> Restart and install
          </button>
        ) : (
          <button className="btn" disabled={s.status === 'checking' || s.status === 'downloading'} onClick={() => void window.facet.updates.check()}>
            {s.status === 'checking' ? <Loader2 size={14} className="spin" /> : <RotateCw size={14} />} Check for updates
          </button>
        )}
      </div>
    </div>
  )
}
