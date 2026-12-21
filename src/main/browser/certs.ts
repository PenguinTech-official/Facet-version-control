import { app, ipcMain, webContents, type Session, type WebContents } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BROWSER_IPC, type CertProblem } from '@shared/browser'

/**
 * Sites whose certificate isn't trusted (a camera recorder, a router, a test server with its own certificate). As in
 * Firefox, Auralis refuses them; on its warning page you can accept the risk for that site. The exception holds only
 * for that exact certificate (its fingerprint): if the site's certificate ever changes, Auralis warns again. Nothing
 * else changes about checking certificates, and other Facet apps are never affected.
 */

interface Exception {
  /** The site's name (as in the address, without the port). */
  host: string
  fingerprint: string
  added: number
}

let saved: Exception[] = []
/** Private and Tor windows: only until Auralis closes. */
const temporary = new Map<string, string>()
/** The certificate each page was last refused, by page and host, for its warning page. */
const refused = new Map<string, CertProblem>()

const file = (): string => join(app.getPath('userData'), 'browser-cert-exceptions.json')

function load(): void {
  try {
    if (existsSync(file())) saved = (JSON.parse(readFileSync(file(), 'utf8')) as Exception[]).filter((x) => x && typeof x.host === 'string' && typeof x.fingerprint === 'string')
  } catch {
    saved = []
  }
}
const save = (): Promise<void> => writeFile(file(), JSON.stringify(saved, null, 1)).catch(() => undefined)

const hostOf = (url: string): string | null => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'wss:' ? u.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

/** Sites whose certificate changed since you accepted it: their tabs are covered by the warning again. */
const changed = new Map<string, CertProblem>()

/**
 * Each browser session checks certificates itself: Chromium's verdict stands, except that a certificate you
 * accepted for its site counts as trusted. This runs for every new certificate. Chromium also remembers, until
 * Auralis restarts, that a site was let through; a new certificate on such a site is noted here, and the tab
 * shows the warning again over it.
 */
function trustAccepted(ses: Session, ephemeral: boolean): void {
  ses.setCertificateVerifyProc((req, callback) => {
    if (req.errorCode === 0) return callback(-3) // Chromium already trusts it
    const host = req.hostname.toLowerCase()
    const accepted = ephemeral ? temporary.get(host) : saved.find((x) => x.host === host)?.fingerprint
    const cert = req.certificate
    if (accepted && accepted === cert.fingerprint) {
      changed.delete(host)
      return callback(0)
    }
    if (accepted)
      changed.set(host, {
        host,
        error: req.verificationResult,
        fingerprint: cert.fingerprint,
        subject: cert.subjectName,
        issuer: cert.issuerName,
        validFrom: cert.validStart * 1000,
        validTo: cert.validExpiry * 1000,
        selfSigned: cert.issuerName === cert.subjectName
      })
    callback(-3)
  })
}

export function setupCertificates(sessions: { session: Session; ephemeral: boolean }[], isBrowserSession: (s: Session) => boolean, isEphemeral: (s: Session) => boolean): void {
  load()
  for (const s of sessions) trustAccepted(s.session, s.ephemeral)
  // Chromium keeps its verdict on a certificate until Auralis restarts, so one accepted while running comes back
  // here: let exactly that certificate through. Anything else is refused and kept for the tab's warning page.
  app.on('certificate-error', (event, wc: WebContents, url, error, cert, callback) => {
    if (wc.isDestroyed() || !isBrowserSession(wc.session)) return
    const host = hostOf(url)
    if (!host) return
    const accepted = isEphemeral(wc.session) ? temporary.get(host) : saved.find((x) => x.host === host)?.fingerprint
    if (accepted && accepted === cert.fingerprint) {
      event.preventDefault()
      callback(true)
      return
    }
    refused.set(`${wc.id} ${host}`, {
      host,
      error,
      fingerprint: cert.fingerprint,
      subject: cert.subjectName,
      issuer: cert.issuerName,
      validFrom: cert.validStart * 1000,
      validTo: cert.validExpiry * 1000,
      selfSigned: cert.issuerName === cert.subjectName
    })
    wc.once('destroyed', () => refused.delete(`${wc.id} ${host}`))
  })

  ipcMain.handle(BROWSER_IPC.certProblem, (_e, wcId: unknown, url: unknown) => {
    const host = typeof url === 'string' ? hostOf(url) : null
    return host && typeof wcId === 'number' ? (refused.get(`${wcId} ${host}`) ?? changed.get(host) ?? null) : null
  })

  // The address bar: this tab's site is only trusted because you accepted its certificate ("accepted"), or its
  // certificate has changed since ("changed": the tab warns again).
  ipcMain.handle(BROWSER_IPC.certAccepted, (_e, wcId: unknown, url: unknown) => {
    const host = typeof url === 'string' ? hostOf(url) : null
    const guest = typeof wcId === 'number' ? webContents.fromId(wcId) : null
    if (!host || !guest || guest.isDestroyed()) return 'none'
    const known = isEphemeral(guest.session) ? temporary.has(host) : saved.some((x) => x.host === host)
    return !known ? 'none' : changed.has(host) ? 'changed' : 'accepted'
  })

  // Accept: only a certificate this page was actually refused, so nothing else can be let through this way.
  ipcMain.handle(BROWSER_IPC.certAccept, async (_e, wcId: unknown, url: unknown) => {
    const host = typeof url === 'string' ? hostOf(url) : null
    if (!host || typeof wcId !== 'number') return false
    const problem = refused.get(`${wcId} ${host}`) ?? changed.get(host)
    if (!problem) return false
    const guest = webContents.fromId(wcId)
    if (!guest || guest.isDestroyed() || !isBrowserSession(guest.session)) return false
    if (isEphemeral(guest.session)) temporary.set(host, problem.fingerprint)
    else {
      saved = [...saved.filter((x) => x.host !== host), { host, fingerprint: problem.fingerprint, added: Date.now() }]
      await save()
    }
    changed.delete(host)
    return true
  })
}

/** Clear browsing data: accepted certificates are forgotten too. */
export async function clearCertExceptions(): Promise<void> {
  saved = []
  temporary.clear()
  await save()
}
