import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, ShieldAlert } from 'lucide-react'
import type { CertProblem } from '@shared/browser'

/** Chromium's certificate errors are -200 to -299. */
export const isCertError = (code: number): boolean => code <= -200 && code > -300

const REASON: Record<string, string> = {
  'net::ERR_CERT_AUTHORITY_INVALID': "The certificate isn't from an authority Windows trusts. Devices like recorders, cameras and routers often make their own.",
  'net::ERR_CERT_COMMON_NAME_INVALID': 'The certificate is for a different address than the one you opened.',
  'net::ERR_CERT_DATE_INVALID': "The certificate has expired or isn't valid yet. Check this PC's date too.",
  'net::ERR_CERT_WEAK_SIGNATURE_ALGORITHM': 'The certificate is signed in an old, weak way.',
  'net::ERR_CERT_REVOKED': 'The certificate was withdrawn by whoever issued it.',
  'net::ERR_CERT_INVALID': "The certificate couldn't be read."
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/**
 * Option A: a warning page, as in Firefox. "Advanced" shows why and the certificate; "Accept the risk and continue"
 * trusts that exact certificate for that site. A revoked certificate can't be accepted.
 */
export function CertWarning({ wcId, url, code, onAccepted, onBack }: { wcId: number | null; url: string; code: number; onAccepted(): void; onBack(): void }) {
  const [problem, setProblem] = useState<CertProblem | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  let host = url
  try {
    host = new URL(url).host
  } catch {
    /* keep the address as it is */
  }

  useEffect(() => {
    if (wcId === null) return
    let live = true
    void window.facet.browser.certProblem(wcId, url).then((p) => live && setProblem(p))
    return () => {
      live = false
    }
  }, [wcId, url])

  const revoked = problem?.error === 'net::ERR_CERT_REVOKED' || code === -201
  const accept = async (): Promise<void> => {
    if (wcId === null) return
    setBusy(true)
    if (await window.facet.browser.certAccept(wcId, url)) onAccepted()
    setBusy(false)
  }

  return (
    <div className="page-error">
      <div className="cert-warning">
      <ShieldAlert size={38} />
      <h2>Warning: this connection isn't private</h2>
      <p className="setting-hint">
        Auralis couldn't confirm that <b>{host}</b> is who it says. Someone could be reading or changing what you send. If this is your own device on
        your network, it's usually safe to continue.
      </p>
      <p className="page-error-url">{url}</p>
      <div className="cert-actions">
        <button className="btn primary" onClick={onBack}>
          Go back
        </button>
        <button className="btn" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Advanced
        </button>
      </div>
      {open && (
        <div className="cert-details">
          <p>{REASON[problem?.error ?? ''] ?? `The certificate wasn't accepted (${problem?.error ?? code}).`}</p>
          {problem && (
            <dl>
              <dt>Issued to</dt>
              <dd>{problem.subject || '—'}</dd>
              <dt>Issued by</dt>
              <dd>{problem.selfSigned ? 'Itself (self-signed)' : problem.issuer || '—'}</dd>
              <dt>Valid</dt>
              <dd>
                {day.format(problem.validFrom)} to {day.format(problem.validTo)}
              </dd>
              <dt>Fingerprint</dt>
              <dd className="mono">{problem.fingerprint.replace(/^sha256\//, '')}</dd>
            </dl>
          )}
          {revoked ? (
            <p className="setting-hint">A withdrawn certificate can't be accepted.</p>
          ) : (
            <>
              <p className="setting-hint">Auralis will remember this certificate for {host}. If it ever changes, you'll be warned again.</p>
              <button className="btn danger" disabled={busy || !problem} onClick={() => void accept()}>
                Accept the risk and continue
              </button>
            </>
          )}
        </div>
      )}
      </div>
    </div>
  )
}
