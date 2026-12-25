import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BROWSER_IPC, ieHost, isLocalHost, isRoute, type IeCommand, type IeEvent, type IePlace } from '@shared/browser'
import { getSettings } from '../settings'
import { signInFor } from './signIn'

/**
 * Internet Explorer mode: a tab shown by Windows' own IE engine in native/ie/FacetIe.exe, for cameras and recorders
 * whose live view needs an ActiveX plug-in. One program per tab, laid over the tab's page area. Only sites listed in
 * Settings (ieSites) open in it, and it refuses to leave them. IE uses Windows' connection, so windows set to the
 * proxy, Tor or private never use it.
 */

const running = new Map<string, ChildProcessWithoutNullStreams>()
const keyOf = (wc: WebContents, tab: string): string => `${wc.id} ${tab}`

const exePath = (): string =>
  app.isPackaged ? join(process.resourcesPath, 'native', 'FacetIe.exe') : join(app.getAppPath(), 'resources', 'native', 'FacetIe.exe')

const place = (p: unknown): IePlace | null => {
  const v = p as Record<string, unknown> | null
  if (!v || !['x', 'y', 'w', 'h'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k]) && Math.abs(v[k] as number) < 32768)) return null
  return { x: Math.round(v.x as number), y: Math.round(v.y as number), w: Math.round(v.w as number), h: Math.round(v.h as number), show: v.show === true }
}

function open(sender: WebContents, tab: string, url: unknown, route: unknown, at: unknown): string {
  const s = getSettings()
  const where = place(at)
  const win = BrowserWindow.fromWebContents(sender)
  const host = typeof url === 'string' && url.length < 8192 ? ieHost(url) : ''
  if (!win || !where || !host || !s.ieSites.includes(host)) return 'This site isn’t set to open in Internet Explorer mode.'
  if (!isRoute(route) || (route !== 'normal' && route !== 'direct')) return 'Internet Explorer mode works only in windows without a proxy or Tor, and not in private windows.'
  if (route === 'normal' && s.proxyMode === 'manual' && !isLocalHost(host)) return 'Internet Explorer mode can’t use the proxy from Settings, so it opens only addresses on your own network while the proxy is on.'
  if (!existsSync(exePath())) return 'The Internet Explorer mode program is missing. Install Facet again; an antivirus may have removed it.'

  const key = keyOf(sender, tab)
  close(key)
  const child = spawn(exePath(), [], { stdio: 'pipe' })
  running.set(key, child)
  const tell = (e: IeEvent): void => {
    if (running.get(key) === child && !sender.isDestroyed()) sender.send(BROWSER_IPC.ieEvent, tab, e)
  }
  const send = (o: object): void => void (child.stdin.writable && child.stdin.write(JSON.stringify(o) + '\n'))
  let ended = false
  let name = ''
  const over = (): void => {
    if (ended) return
    ended = true
    tell({ type: 'ended' })
    if (running.get(key) === child) running.delete(key)
  }
  child.on('error', over)
  child.on('exit', over)
  child.stdin.on('error', () => undefined)
  child.stderr.resume()
  let buffered = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    const lines = (buffered + chunk).split(/\r?\n/)
    buffered = lines.pop() ?? ''
    for (const line of lines) {
      let e: Record<string, unknown>
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      if (e.type === 'key') {
        if (running.get(key) !== child || sender.isDestroyed()) continue
        sender.focus()
        sender.send('facet:forwarded-key', { key: e.key, code: '', ctrlKey: e.ctrlKey, metaKey: false, shiftKey: e.shiftKey, altKey: e.altKey })
      } else if (e.type === 'filled') tell({ type: 'filled', ok: e.ok === true, name })
      else tell(e as unknown as IeEvent)
    }
  })
  // Handles are 64-bit numbers: sent as text.
  const handle = win.getNativeWindowHandle()
  const parent = (handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString()
  send({ cmd: 'open', parent, url, hosts: s.ieSites, ...where })
  const login = signInFor(url as string)
  if (login) {
    name = login.name
    send({ cmd: 'fill', host, user: login.user, pass: login.pass })
  }
  return ''
}

function close(key: string): void {
  const child = running.get(key)
  running.delete(key)
  child?.kill()
}

export function setupIe(): void {
  const watched = new WeakSet<WebContents>()
  ipcMain.handle(BROWSER_IPC.ieOpen, (e, tab: unknown, url: unknown, route: unknown, at: unknown) => {
    if (typeof tab !== 'string') return 'Unknown tab.'
    const wc = e.sender
    if (!watched.has(wc)) {
      watched.add(wc)
      const id = wc.id
      const all = (): void => [...running.keys()].filter((k) => k.startsWith(`${id} `)).forEach(close)
      wc.on('destroyed', all)
      wc.on('did-start-navigation', (d) => d.isMainFrame && !d.isSameDocument && all())
    }
    return open(wc, tab, url, route, at)
  })
  ipcMain.on(BROWSER_IPC.ieCommand, (e, tab: unknown, c: IeCommand) => {
    if (typeof tab !== 'string' || !c) return
    const key = keyOf(e.sender, tab)
    if (c.cmd === 'close') return close(key)
    const child = running.get(key)
    if (!child?.stdin.writable) return
    const send = (o: object): void => void child.stdin.write(JSON.stringify(o) + '\n')
    if (c.cmd === 'place') {
      const p = place(c)
      if (p) send({ cmd: 'place', ...p })
    } else if (c.cmd === 'go') {
      if (typeof c.url === 'string' && getSettings().ieSites.includes(ieHost(c.url))) send({ cmd: 'go', url: c.url })
    } else if (['back', 'forward', 'reload', 'stop'].includes(c.cmd)) send({ cmd: c.cmd })
  })
  app.on('will-quit', () => [...running.keys()].forEach(close))
}
