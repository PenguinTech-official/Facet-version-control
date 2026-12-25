import type { Session } from 'electron'
import { resolveCname } from 'node:dns/promises'
import { connect, type SecureVersion } from 'node:tls'
import type { PageProblem } from '@shared/browser'

/**
 * Why a site doesn't open, beyond the browser's error code. It looks up the name and tries the secure handshake again, by
 * itself and without asking for a page. Only where the tab connects directly: a proxy or VPN is never gone around.
 */

type Hands = 'ok' | 'refused' | 'unreachable'

/** Whether a server agrees on a secure connection. Its certificate is another matter: that has its own warning page. */
function handshake(host: string, port: number, min: SecureVersion, max: SecureVersion): Promise<Hands> {
  return new Promise((resolve) => {
    const s = connect({ host, port, servername: /^[\d.]+$|:/.test(host) ? undefined : host, minVersion: min, maxVersion: max })
    const end = (r: Hands): void => {
      s.destroy()
      resolve(r)
    }
    s.setTimeout(4000, () => end('unreachable'))
    s.once('secureConnect', () => end('ok'))
    s.once('error', (e: NodeJS.ErrnoException) => {
      const code = e.code ?? ''
      if (/CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|CA_/.test(code)) end('ok') // they agreed; only the certificate isn't trusted
      else end(/^(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)$/.test(code) ? 'unreachable' : 'refused')
    })
  })
}

const site = (host: string): string => host.split('.').slice(-2).join('.')
/** Looked up the way the tab does it, so Secure DNS stays in use. */
const known = (ses: Session, host: string): Promise<boolean> =>
  ses.resolveHost(host).then(
    () => true,
    () => false
  )

export async function pageProblem(ses: Session, url: string, code: number): Promise<PageProblem> {
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol) || (await ses.resolveProxy(url)) !== 'DIRECT') return {}
  const host = u.hostname
  const at = (h: string): string => {
    const v = new URL(url)
    v.hostname = h
    return v.href
  }
  if (code === -105 || code === -137) {
    const other = host.startsWith('www.') ? host.slice(4) : `www.${host}`
    return host.includes('.') && !/^[\d.]+$/.test(host) && (await known(ses, other)) ? { better: at(other), why: `The address ${other} does exist.` } : {}
  }
  if (u.protocol !== 'https:' || ![-107, -113, -100, -101, -117].includes(code)) return {}
  const port = Number(u.port) || 443
  const [modern, old, alias] = await Promise.all([
    handshake(host, port, 'TLSv1.2', 'TLSv1.3'),
    handshake(host, port, 'TLSv1', 'TLSv1.1'),
    resolveCname(host).then(
      (l) => l[0]?.toLowerCase().replace(/\.$/, '') ?? '',
      () => ''
    )
  ])
  if (alias && alias !== host && site(alias) === site(host) && (await handshake(alias, port, 'TLSv1.2', 'TLSv1.3')) === 'ok')
    return { better: at(alias), why: `${host} is only another name for ${alias}, and its server isn't set up for that name. ${alias} itself works.` }
  if (modern === 'ok') return { why: 'A new try just now did get a secure connection. Try again.' }
  if (old === 'ok') return { why: 'The site only offers TLS 1.0 or 1.1. These are outdated and can be broken into, so browsers stopped using them.' }
  if (modern === 'refused') return { why: 'Its server refused every kind of secure connection Auralis tried. It probably is not set up for this address.' }
  return {}
}
