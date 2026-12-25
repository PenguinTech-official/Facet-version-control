import { app, BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { BROWSER_IPC, type TorStatus } from '@shared/browser'

/**
 * Runs the bundled tor.exe (Tor's official Expert Bundle, fetched by scripts/fetch-tor.mjs) as a SOCKS5 proxy for
 * private tabs. The port is chosen before Tor starts and private tabs point at it straight away, so while Tor is
 * still connecting (or if it fails) private pages fail to load rather than going around it.
 */

let child: ChildProcess | null = null
let port = 0
let stopping = false
let status: TorStatus = { state: 'off', progress: 0 }

const exePath = (): string =>
  app.isPackaged ? join(process.resourcesPath, 'tor', 'tor.exe') : join(app.getAppPath(), 'vendor', 'tor', 'tor.exe')

function setStatus(next: TorStatus): void {
  status = next
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(BROWSER_IPC.torChanged, status)
}

export const torStatus = (): TorStatus => status

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const p = (srv.address() as { port: number }).port
      srv.close(() => resolve(p))
    })
  })
}

/** Starts Tor if it isn't running; returns the SOCKS port private tabs should use (Tor may still be connecting). */
export async function startTor(): Promise<number> {
  if (child) return port
  if (!port) port = await freePort()
  const exe = exePath()
  if (!existsSync(exe)) {
    setStatus({ state: 'error', progress: 0, message: "Tor isn't included in this copy of Facet." })
    return port
  }
  const dataDir = join(app.getPath('userData'), 'tor')
  mkdirSync(dataDir, { recursive: true })
  stopping = false
  setStatus({ state: 'starting', progress: 0, message: 'Starting Tor' })
  const proc = spawn(
    exe,
    [
      '--ignore-missing-torrc',
      '-f', join(dataDir, 'torrc'),
      '--DataDirectory', dataDir,
      '--SocksPort', `127.0.0.1:${port}`,
      '--ClientOnly', '1',
      '--__OwningControllerProcess', String(process.pid), // Tor quits if Facet goes away without stopping it
      '--Log', 'notice stdout'
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  child = proc
  let buffered = ''
  let lastError = ''
  const onData = (chunk: Buffer): void => {
    buffered += chunk.toString('utf8')
    const lines = buffered.split(/\r?\n/)
    buffered = lines.pop() ?? ''
    for (const line of lines) {
      const boot = /Bootstrapped (\d+)%[^:]*: (.*)$/.exec(line)
      if (boot) {
        const progress = Number(boot[1])
        setStatus(progress >= 100 ? { state: 'ready', progress: 100 } : { state: 'starting', progress, message: boot[2] })
      } else if (/\[err\]/.test(line)) {
        lastError = line.replace(/^.*\[err\]\s*/, '')
      }
    }
  }
  proc.stdout?.on('data', onData)
  proc.stderr?.on('data', onData)
  proc.on('error', (e) => {
    if (child === proc) child = null
    setStatus({ state: 'error', progress: 0, message: `Tor couldn't start: ${e.message}` })
  })
  proc.on('exit', (code) => {
    if (child === proc) child = null
    if (stopping) return
    setStatus({ state: 'error', progress: 0, message: lastError || `Tor stopped unexpectedly (code ${code}).` })
  })
  return port
}

export function stopTor(): void {
  stopping = true
  child?.kill()
  child = null
  if (status.state !== 'off') setStatus({ state: 'off', progress: 0 })
}

/** New circuits: restarts Tor on the same port (pages already open reconnect through the new circuits). */
export async function restartTor(): Promise<number> {
  stopTor()
  await new Promise((r) => setTimeout(r, 300))
  return startTor()
}

app.on('will-quit', () => stopTor())
