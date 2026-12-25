import type { Extension, ProxyConfig } from 'electron'

/** The rules behind what extensions may do: comparing access, and reading a proxy they ask for. */

export interface Access {
  permissions?: string[]
  origins?: string[]
}

/** "https://*.example.com/x" as its parts; null when it isn't a pattern for websites. */
function parts(pattern: string): { scheme: string; host: string } | null {
  if (pattern === '<all_urls>') return { scheme: 'any', host: '*' }
  const m = /^(\*|[a-z]+):\/\/([^/]*)(?:\/|$)/i.exec(pattern)
  return m ? { scheme: m[1].toLowerCase(), host: m[2].toLowerCase() } : null
}

/** Whether access to `have` includes all of `want`. */
export function covers(have: string, want: string): boolean {
  if (have === want) return true
  const a = parts(have)
  const b = parts(want)
  if (!a || !b) return false
  const scheme = a.scheme === 'any' || a.scheme === b.scheme || (a.scheme === '*' && ['http', 'https', 'ws', 'wss'].includes(b.scheme))
  const host = a.host === '*' || a.host === b.host || (a.host.startsWith('*.') && (b.host === a.host.slice(2) || b.host.endsWith(a.host.slice(1))))
  return scheme && host
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** What an extension got when you added it, with what you allowed later. */
export function accessNow(e: Extension, later: string[]): Required<Access> {
  const m = e.manifest as Record<string, unknown>
  const all = [...strings(m.permissions), ...strings(m.host_permissions), ...later]
  return { permissions: all.filter((p) => !parts(p)), origins: all.filter((p) => parts(p)) }
}

/** The part of a request that isn't covered yet. */
export function missing(have: Required<Access>, want: Access): string[] {
  return [
    ...strings(want?.permissions).filter((p) => !have.permissions.includes(p)),
    ...strings(want?.origins).filter((o) => !have.origins.some((h) => covers(h, o)))
  ]
}

/** An extension can only ask for what its manifest announces. */
export function announced(e: Extension, wanted: string[]): boolean {
  const m = e.manifest as Record<string, unknown>
  const may = [m.permissions, m.host_permissions, m.optional_permissions, m.optional_host_permissions].flatMap(strings)
  return wanted.every((w) => may.some((p) => covers(p, w)))
}

interface ChromeProxy {
  mode?: string
  pacScript?: { url?: string; data?: string }
  rules?: Record<'singleProxy' | 'proxyForHttp' | 'proxyForHttps' | 'proxyForFtp' | 'fallbackProxy', { scheme?: string; host?: string; port?: number } | undefined> & { bypassList?: string[] }
}

/** chrome.proxy's value in Electron's words. null: not a proxy we understand. */
export function proxyConfig(value: unknown): ProxyConfig | null {
  const v = (value ?? {}) as ChromeProxy
  if (v.mode === 'direct' || v.mode === 'auto_detect' || v.mode === 'system') return { mode: v.mode }
  if (v.mode === 'pac_script') {
    if (typeof v.pacScript?.data === 'string') return { mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(v.pacScript.data).toString('base64')}` }
    return typeof v.pacScript?.url === 'string' && /^(https?|data):/i.test(v.pacScript.url) ? { mode: 'pac_script', pacScript: v.pacScript.url } : null
  }
  if (v.mode !== 'fixed_servers' || !v.rules) return null
  const server = (p?: { scheme?: string; host?: string; port?: number }): string | null => {
    if (!p) return null
    const scheme = p.scheme ?? 'http'
    if (!/^(http|https|socks4|socks5|quic)$/.test(scheme) || typeof p.host !== 'string' || !/^([a-z0-9.-]{1,253}|\[?[0-9a-f:]{2,45}\]?)$/i.test(p.host)) return null
    const port = p.port ?? (scheme === 'https' ? 443 : scheme.startsWith('socks') ? 1080 : 80)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return `${scheme}://${p.host.includes(':') && !p.host.startsWith('[') ? `[${p.host}]` : p.host}:${port}`
  }
  const r = v.rules
  let rules = ''
  if (r.singleProxy) rules = server(r.singleProxy) ?? ''
  else {
    const list = ([['http', r.proxyForHttp], ['https', r.proxyForHttps], ['ftp', r.proxyForFtp], ['socks', r.fallbackProxy]] as const).map(([k, p]) => [k, server(p)] as const)
    rules = list.filter(([, p]) => p).map(([k, p]) => `${k}=${p}`).join(';')
  }
  if (!rules) return null
  const bypass = strings(r.bypassList).filter((b) => /^[\w.*:/<>\[\]-]{1,260}$/.test(b))
  return { mode: 'fixed_servers', proxyRules: rules, proxyBypassRules: bypass.join(',') }
}

/** The servers a proxy value names, to know whose sign-in question belongs to the extension. */
export function usesServer(value: unknown, host: string, port: number): boolean {
  const v = (value ?? {}) as ChromeProxy
  if (v.mode === 'pac_script') return `${v.pacScript?.data ?? ''}`.includes(host)
  return Object.values(v.rules ?? {}).some((p) => !!p && !Array.isArray(p) && String(p.host).toLowerCase() === host.toLowerCase() && (p.port ?? port) === port)
}
