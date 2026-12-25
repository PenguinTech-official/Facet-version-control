import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { connect, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { connect as tlsConnect, getCACertificates } from 'node:tls'
import { join } from 'node:path'
import type { ProxyTest } from '@shared/browser'
import type { Settings } from '@shared/types'

/**
 * Proxies that need a user name and password. The sign-in is kept for one proxy (its type, host and port), encrypted
 * by Windows, and is never sent anywhere else or back to the UI.
 *
 * Chromium signs in to HTTP and HTTPS proxies itself (app 'login' event), but can't sign in to a SOCKS5 proxy. For
 * those a small relay listens on this PC only: Auralis talks to it as an HTTP proxy, and it signs in to the real one.
 * The relay asks for a random password made at each start, so other programs can't use your proxy through it.
 */

type Server_ = Pick<Settings, 'proxyScheme' | 'proxyHost' | 'proxyPort'>
interface Login {
  user: string
  pass: string
}

const file = (): string => join(app.getPath('userData'), 'proxy-login.json')
export const serverKey = (s: Server_): string => `${s.proxyScheme}://${s.proxyHost.toLowerCase()}:${s.proxyPort}`
const bare = (host: string): string => host.replace(/^\[|\]$/g, '').toLowerCase()

let cached: { server: string; login: Login } | null | undefined

function read(): { server: string; login: Login } | null {
  if (cached !== undefined) return cached
  cached = null
  try {
    if (existsSync(file())) {
      const v = JSON.parse(readFileSync(file(), 'utf8')) as { server: string; login: string }
      cached = { server: v.server, login: JSON.parse(safeStorage.decryptString(Buffer.from(v.login, 'base64'))) as Login }
    }
  } catch {
    /* unreadable (another Windows user, a damaged file): ask for it again */
  }
  return cached
}

export function loginFor(s: Server_): Login | null {
  const v = read()
  return v && v.server === serverKey(s) ? v.login : null
}

export function saveLogin(s: Server_, login: Login | null): boolean {
  if (!login) {
    cached = null
    rmSync(file(), { force: true })
    return true
  }
  if (!safeStorage.isEncryptionAvailable()) return false
  cached = { server: serverKey(s), login }
  writeFileSync(file(), JSON.stringify({ server: cached.server, login: safeStorage.encryptString(JSON.stringify(login)).toString('base64') }))
  return true
}

// ---------- SOCKS5 ----------

export class ProxyError extends Error {
  constructor(
    public state: ProxyTest['state'],
    message = state as string
  ) {
    super(message)
  }
}

/** Reads exact byte counts from a socket, then hands it back untouched. */
function reader(sock: Socket): { take(n: number): Promise<Buffer>; done(): void } {
  let buf = Buffer.alloc(0)
  let want: { n: number; ok(b: Buffer): void; no(e: Error): void } | null = null
  const pump = (): void => {
    if (!want || buf.length < want.n) return
    const { n, ok } = want
    want = null
    const out = buf.subarray(0, n)
    buf = buf.subarray(n)
    ok(out)
  }
  const onData = (d: Buffer): void => {
    buf = Buffer.concat([buf, d])
    pump()
  }
  const onEnd = (): void => want?.no(new ProxyError('refused'))
  sock.on('data', onData)
  sock.on('close', onEnd)
  return {
    take: (n) => new Promise((ok, no) => ((want = { n, ok, no }), sock.destroyed ? no(new ProxyError('refused')) : pump())),
    done: () => {
      sock.off('data', onData)
      sock.off('close', onEnd)
      sock.pause()
      if (buf.length) sock.unshift(buf)
    }
  }
}

function open(host: string, port: number, ms = 15_000): Promise<Socket> {
  return new Promise((ok, no) => {
    const sock = connect({ host: bare(host), port })
    const timer = setTimeout(() => sock.destroy(new Error('timeout')), ms)
    sock.once('connect', () => (clearTimeout(timer), ok(sock)))
    // Stays on: an error on an idle socket must never be left unhandled.
    sock.on('error', () => (clearTimeout(timer), no(new ProxyError('unreachable'))))
  })
}

/** Opens a connection to host:port through a SOCKS5 proxy; the proxy looks the name up. */
export async function socksConnect(proxy: { host: string; port: number }, login: Login | null, host: string, port: number): Promise<Socket> {
  const sock = await open(proxy.host, proxy.port)
  const timer = setTimeout(() => sock.destroy(), 30_000)
  const r = reader(sock)
  try {
    sock.write(Buffer.from(login ? [5, 2, 0, 2] : [5, 1, 0]))
    const [ver, method] = await r.take(2)
    if (ver !== 5) throw new ProxyError('wrongType')
    if (method === 255) throw new ProxyError(login ? 'badLogin' : 'needsLogin')
    if (method === 2 && login) {
      const u = Buffer.from(login.user).subarray(0, 255)
      const p = Buffer.from(login.pass).subarray(0, 255)
      sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]))
      if ((await r.take(2))[1] !== 0) throw new ProxyError('badLogin')
    } else if (method !== 0) throw new ProxyError('wrongType')
    const name = Buffer.from(bare(host))
    if (name.length > 255) throw new ProxyError('blocked')
    sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]))
    const head = await r.take(4)
    if (head[1] !== 0) throw new ProxyError('blocked')
    await r.take((head[3] === 1 ? 4 : head[3] === 4 ? 16 : (await r.take(1))[0]) + 2)
    r.done()
    return sock
  } catch (e) {
    r.done()
    sock.destroy()
    throw e
  } finally {
    clearTimeout(timer)
  }
}

// ---------- the relay ----------

interface Relay {
  key: string
  port: number
  token: string
  server: Server
}
let relay: Relay | null = null

async function startRelay(s: Server_, login: Login): Promise<Relay> {
  const key = `${serverKey(s)} ${login.user} ${login.pass}`
  if (relay?.key === key) return relay
  stopRelay()
  const token = randomBytes(24).toString('hex')
  const allowed = `Basic ${Buffer.from(`auralis:${token}`).toString('base64')}`
  const proxy = { host: s.proxyHost, port: s.proxyPort }

  const server = createServer(async (req, res) => {
    if (req.headers['proxy-authorization'] !== allowed) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="Auralis"' }).end()
      return
    }
    try {
      const u = new URL(req.url ?? '')
      if (u.protocol !== 'http:') throw new Error('not http')
      const sock = await socksConnect(proxy, login, u.hostname, Number(u.port) || 80)
      const headers = { ...req.headers }
      delete headers['proxy-authorization']
      delete headers['proxy-connection']
      const out = request({ createConnection: () => sock, path: u.pathname + u.search, method: req.method, headers }, (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.rawHeaders)
        reply.on('error', () => res.destroy())
        reply.pipe(res)
      })
      out.on('error', () => res.destroy())
      res.on('close', () => sock.destroy())
      out.on('socket', () => sock.resume()) // it was paused after the handshake
      req.pipe(out)
    } catch {
      res.destroy()
    }
  })
  server.on('connect', async (req, client: Socket, head: Buffer) => {
    client.on('error', () => client.destroy())
    if (req.headers['proxy-authorization'] !== allowed) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Auralis"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    try {
      const at = (req.url ?? '').lastIndexOf(':')
      const sock = await socksConnect(proxy, login, req.url!.slice(0, at), Number(req.url!.slice(at + 1)))
      if (client.destroyed) return void sock.destroy()
      sock.on('close', () => client.destroy())
      client.on('close', () => sock.destroy())
      client.write('HTTP/1.1 200 OK\r\n\r\n')
      if (head.length) sock.write(head)
      sock.pipe(client)
      client.pipe(sock)
    } catch {
      client.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    }
  })
  await new Promise<void>((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
  relay = { key, token, server, port: (server.address() as { port: number }).port }
  return relay
}

function stopRelay(): void {
  relay?.server.close()
  relay?.server.closeAllConnections()
  relay = null
}

/** Where Chromium should connect for the proxy in Settings: the proxy itself, or the relay that signs in to it. */
export async function throughRelay(line: string, s: Server_): Promise<string> {
  const login = s.proxyScheme === 'socks5' ? loginFor(s) : null
  if (!login) {
    stopRelay()
    return line
  }
  return `PROXY 127.0.0.1:${(await startRelay(s, login)).port}`
}

/** The proxy as the user knows it, instead of the relay's own address. */
export const showRoute = (route: string, s: Server_): string => (relay ? route.replaceAll(`PROXY 127.0.0.1:${relay.port}`, `SOCKS5 ${s.proxyHost}:${s.proxyPort}`) : route)

/** The sign-in for a proxy that asks for one: only the relay's or the proxy's from Settings. */
export function answerFor(host: string, port: number, s: Server_): Login | null {
  if (relay && host === '127.0.0.1' && port === relay.port) return { user: 'auralis', pass: relay.token }
  return s.proxyScheme !== 'socks5' && bare(host) === bare(s.proxyHost) && port === s.proxyPort ? loginFor(s) : null
}

// ---------- trying the proxy ----------

/** Asks the proxy for a connection to the site, to say what exactly is wrong. route: "SOCKS5 host:port". */
export async function tryProxy(route: string, url: URL, s: Server_): Promise<ProxyTest> {
  const m = /^(SOCKS5|SOCKS|PROXY|HTTPS) (.+):(\d+)/.exec(route)
  if (!m) return { state: 'direct', server: '' }
  const [, kind, host, p] = m
  const port = Number(p)
  const server = `${kind === 'PROXY' ? 'HTTP' : kind} ${host}:${port}`
  const same = bare(host) === bare(s.proxyHost) && port === s.proxyPort
  const login = same ? loginFor(s) : null
  const target = Number(url.port) || (url.protocol === 'http:' ? 80 : 443)
  const start = Date.now()
  try {
    if (kind.startsWith('SOCKS')) (await socksConnect({ host, port }, login, url.hostname, target)).destroy()
    else await tryHttp(kind === 'HTTPS', host, port, login, url, target)
    return { state: 'ok', server, ms: Date.now() - start }
  } catch (e) {
    return { state: e instanceof ProxyError ? e.state : 'unreachable', server }
  }
}

async function tryHttp(secure: boolean, host: string, port: number, login: Login | null, url: URL, target: number): Promise<void> {
  let sock = await open(host, port, 10_000)
  if (secure) {
    const raw = sock
    sock = await new Promise<Socket>((ok, no) => {
      const t = tlsConnect({ socket: raw, servername: /[a-z]/i.test(bare(host)) && !host.startsWith('[') ? host : undefined, host: bare(host), ca: [...getCACertificates('default'), ...getCACertificates('system')] }, () => ok(t))
      t.on('error', () => (raw.destroy(), no(new ProxyError('wrongType'))))
    })
  }
  const auth = login ? `Proxy-Authorization: Basic ${Buffer.from(`${login.user}:${login.pass}`).toString('base64')}\r\n` : ''
  const site = `${url.hostname}:${target}`
  const status = await new Promise<number>((ok, no) => {
    let text = ''
    const timer = setTimeout(() => (sock.destroy(), no(new ProxyError('refused'))), 12_000)
    sock.on('data', (d) => {
      text += d.toString('latin1')
      if (!text.includes('\r\n') && text.length < 200) return
      clearTimeout(timer)
      const m = /^HTTP\/1\.\d (\d{3})/.exec(text)
      if (m) ok(Number(m[1]))
      else no(new ProxyError('wrongType'))
    })
    sock.on('close', () => (clearTimeout(timer), no(new ProxyError('refused'))))
    sock.write(url.protocol === 'http:' ? `HEAD ${url.origin}/ HTTP/1.1\r\nHost: ${url.host}\r\n${auth}Connection: close\r\n\r\n` : `CONNECT ${site} HTTP/1.1\r\nHost: ${site}\r\n${auth}\r\n`)
  })
  sock.destroy()
  if (status === 407) throw new ProxyError(login ? 'badLogin' : 'needsLogin')
  if (url.protocol === 'https:' ? status !== 200 : status >= 502 && status <= 504) throw new ProxyError('blocked')
}
