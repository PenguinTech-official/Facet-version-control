import type { Session } from 'electron'
import type { Settings } from '@shared/types'

/**
 * Auralis' proxy: Windows' own setting (the default), none, or a manual HTTP, HTTPS or SOCKS5 proxy with per-site
 * rules. Manual proxies are applied as a PAC script built here from checked values only (host names, a port, and
 * site patterns), so nothing typed in Settings can run as script. A SOCKS proxy never falls back to a direct
 * connection when it's down: pages fail instead of quietly going around it.
 */

import { SITE_PATTERN } from './sitePattern'

export { SITE_PATTERN }
const HOST = /^[a-z0-9.-]{1,253}$|^\[[0-9a-f:]{2,45}\]$/i

/** The PAC line for the proxy, e.g. "SOCKS5 127.0.0.1:9050". */
export function proxyLine(s: Pick<Settings, 'proxyScheme' | 'proxyHost' | 'proxyPort'>): string | null {
  if (!HOST.test(s.proxyHost) || !(s.proxyPort >= 1 && s.proxyPort <= 65535)) return null
  const kind = s.proxyScheme === 'socks5' ? 'SOCKS5' : s.proxyScheme === 'https' ? 'HTTPS' : 'PROXY'
  return `${kind} ${s.proxyHost}:${Math.round(s.proxyPort)}`
}

/** A PAC script: listed sites take the other road than the default. */
export function pacScript(line: string, viaProxyByDefault: boolean, sites: string[]): string {
  const patterns = sites.filter((p) => SITE_PATTERN.test(p)).map((p) => p.toLowerCase())
  const other = viaProxyByDefault ? 'DIRECT' : line
  const fallback = viaProxyByDefault ? line : 'DIRECT'
  // Local addresses always go direct (a proxy can't reach your own network anyway).
  return `function FindProxyForURL(url, host) {
  host = host.toLowerCase();
  if (isPlainHostName(host) || host === "localhost" || shExpMatch(host, "127.*") || shExpMatch(host, "10.*") || shExpMatch(host, "192.168.*") || /^172\\.(1[6-9]|2\\d|3[01])\\./.test(host)) return "DIRECT";
  var sites = ${JSON.stringify(patterns)};
  for (var i = 0; i < sites.length; i++) {
    var p = sites[i];
    if (p === "*" || host === p || shExpMatch(host, p) || (p.indexOf("*.") !== 0 && dnsDomainIs(host, "." + p))) return ${JSON.stringify(other)};
  }
  return ${JSON.stringify(fallback)};
}`
}

/** road: the PAC line to connect to (see throughRelay); null while no proxy is set up. */
export async function applyProxy(sessions: Session[], s: Settings, road: string | null): Promise<void> {
  const line = s.proxyMode === 'manual' ? road : null
  const config =
    s.proxyMode === 'direct'
      ? { mode: 'direct' as const }
      : s.proxyMode === 'manual' && line
        ? { mode: 'pac_script' as const, pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(pacScript(line, s.proxyDefault === 'proxy', s.proxySites)).toString('base64')}` }
        : { mode: 'system' as const }
  for (const ses of sessions) {
    await ses.setProxy(config)
    await ses.closeAllConnections() // open connections would keep the old route
  }
}

export const proxyChanged = (a: Settings, b: Settings): boolean =>
  a.proxyMode !== b.proxyMode ||
  a.proxyScheme !== b.proxyScheme ||
  a.proxyHost !== b.proxyHost ||
  a.proxyPort !== b.proxyPort ||
  a.proxyDefault !== b.proxyDefault ||
  a.proxySites.join('\n') !== b.proxySites.join('\n')
