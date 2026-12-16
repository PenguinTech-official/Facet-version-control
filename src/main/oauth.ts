import { shell } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { OAuthSettings } from '@shared/mail'

/**
 * "Sign in with Microsoft / Google" for Elaris, the way desktop apps do it (RFC 8252): the sign-in page opens in
 * the user's own browser, and the answer comes back to a one-time server on this computer (loopback only).
 * PKCE ties the answer to this request. Elaris never sees the account password, only tokens for mail.
 */

export type OAuthKind = 'microsoft' | 'google'

export interface Tokens {
  accessToken: string
  refreshToken: string
  /** ms since 1970 */
  expires: number
  email: string
}

const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000

function endpoints(kind: OAuthKind, s: OAuthSettings): { auth: string; token: string; scope: string; clientId: string; secret?: string } {
  if (kind === 'microsoft') {
    const tenant = encodeURIComponent(s.microsoftTenant || 'common')
    return {
      auth: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
      token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      scope: 'offline_access openid email profile https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
      clientId: s.microsoftClientId
    }
  }
  return {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://mail.google.com/',
    clientId: s.googleClientId,
    secret: s.googleClientSecret || undefined
  }
}

const b64url = (b: Buffer): string => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** The e-mail address in a sign-in's ID token (it came straight from the token endpoint over TLS). */
function emailFromIdToken(idToken: string | undefined): string {
  try {
    const claims = JSON.parse(Buffer.from((idToken ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, string>
    return claims.email || claims.preferred_username || claims.upn || ''
  } catch {
    return ''
  }
}

async function tokenRequest(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(String(data.error_description ?? data.error ?? `Sign-in failed (${res.status}).`).split(/\r?\n/)[0])
  return data
}

const PAGE = (title: string, text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;background:#0d0d14;color:#e8e8f0;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="font-weight:600">${title}</h2><p style="color:#9a9ab0">${text}</p></div>`

/** Listens on 127.0.0.1 and ::1 (one port), so "localhost" reaches it whichever the browser picks. */
async function loopback(): Promise<{ port: number; servers: Server[]; wait: Promise<URL> }> {
  let deliver!: (u: URL) => void
  const wait = new Promise<URL>((r) => (deliver = r))
  const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== '/') {
      res.writeHead(404).end()
      return
    }
    const failed = url.searchParams.get('error')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(failed ? PAGE('Sign-in cancelled', 'You can close this tab.') : PAGE('Signed in', 'You can close this tab and go back to Elaris.'))
    deliver(url)
  }
  const v4 = createServer(handler)
  await new Promise<void>((r, j) => v4.once('error', j).listen(0, '127.0.0.1', r))
  const port = (v4.address() as AddressInfo).port
  const servers = [v4]
  const v6 = createServer(handler)
  await new Promise<void>((r) => v6.once('error', () => r()).listen(port, '::1', () => (servers.push(v6), r())))
  return { port, servers, wait }
}

/** Opens the provider's sign-in in the browser and waits for the answer. */
export async function signIn(kind: OAuthKind, settings: OAuthSettings, loginHint?: string): Promise<Tokens> {
  const e = endpoints(kind, settings)
  if (!e.clientId) throw new Error(kind === 'microsoft' ? 'Add your Microsoft app ID in Elaris settings first.' : 'Add your Google client ID in Elaris settings first.')
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))
  const { port, servers, wait } = await loopback()
  const redirect = `http://localhost:${port}`
  try {
    const params = new URLSearchParams({
      client_id: e.clientId,
      response_type: 'code',
      redirect_uri: redirect,
      scope: e.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: kind === 'google' ? 'consent' : 'select_account'
    })
    if (kind === 'google') params.set('access_type', 'offline')
    if (loginHint) params.set('login_hint', loginHint)
    await shell.openExternal(`${e.auth}?${params}`)
    const timeout = new Promise<never>((_, no) => setTimeout(() => no(new Error('Sign-in timed out. Try again.')), SIGN_IN_TIMEOUT_MS))
    const answer = await Promise.race([wait, timeout])
    if (answer.searchParams.get('state') !== state) throw new Error('Sign-in answer did not match. Try again.')
    const err = answer.searchParams.get('error')
    if (err) throw new Error(err === 'access_denied' ? 'Sign-in was cancelled.' : (answer.searchParams.get('error_description') ?? err))
    const code = answer.searchParams.get('code')
    if (!code) throw new Error('Sign-in gave no code. Try again.')
    const body: Record<string, string> = { client_id: e.clientId, grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier }
    if (e.secret) body.client_secret = e.secret
    const t = await tokenRequest(e.token, body)
    const email = emailFromIdToken(t.id_token as string | undefined)
    if (!t.refresh_token) throw new Error('The provider gave no lasting sign-in (refresh token). Try again.')
    return { accessToken: String(t.access_token), refreshToken: String(t.refresh_token), expires: Date.now() + (Number(t.expires_in) || 3600) * 1000, email }
  } finally {
    for (const s of servers) s.close()
  }
}

/** A fresh access token from the lasting sign-in. Providers may also hand out a new refresh token. */
export async function refresh(kind: OAuthKind, settings: OAuthSettings, refreshToken: string): Promise<Omit<Tokens, 'email'>> {
  const e = endpoints(kind, settings)
  const body: Record<string, string> = { client_id: e.clientId, grant_type: 'refresh_token', refresh_token: refreshToken }
  if (kind === 'microsoft') body.scope = e.scope
  if (e.secret) body.client_secret = e.secret
  const t = await tokenRequest(e.token, body)
  return { accessToken: String(t.access_token), refreshToken: String(t.refresh_token ?? refreshToken), expires: Date.now() + (Number(t.expires_in) || 3600) * 1000 }
}
