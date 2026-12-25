import { app, type Session, type WebContents } from 'electron'
import { connect } from 'node:net'
import { BROWSER_IPC } from '@shared/browser'

/**
 * Sign-ins handed over by Netrix. Netrix opens facet-auralis://open?pipe=…&code=… ; the link holds no address and no
 * password, only where to ask: a pipe Netrix keeps open for a few seconds, which answers once to that code with the
 * device's address, user name and password. The sign-in stays in this process's memory, goes into that device's page
 * once, and is then forgotten. It is never written to disk or sent to the window's own UI.
 */

interface SignIn {
  url: URL
  user: string
  pass: string
  name: string
  until: number
}

const LINK = /^facet-auralis:\/\/open\/?\?pipe=(netrix-signin-[0-9a-f]{32})&code=([0-9a-f]{32,128})$/i
const KEEP_MS = 3 * 60_000

let waiting: SignIn | null = null
let forget: NodeJS.Timeout | undefined

function take(): void {
  waiting = null
  clearTimeout(forget)
}

/** Asks Netrix for what the link is about; the device's address, or null when Netrix doesn't answer. */
export function openSignInLink(link: string): Promise<string | null> {
  const m = LINK.exec(link)
  if (!m) return Promise.resolve(null)
  return new Promise((resolve) => {
    let text = ''
    let ended = false
    const done = (url: string | null): void => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      socket.destroy()
      resolve(url)
    }
    const socket = connect(`\\\\.\\pipe\\${m[1]}`)
    const timer = setTimeout(() => done(null), 4000)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(m[2] + '\n'))
    socket.on('error', () => done(null))
    socket.on('data', (chunk) => {
      text += chunk
      if (text.length > 16_384) return done(null)
      if (text.includes('\n')) done(accept(text))
    })
    socket.on('close', () => done(null))
  })
}

function accept(text: string): string | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    if (typeof v.url !== 'string' || v.url.length > 2048) return null
    const url = new URL(v.url)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
    const user = typeof v.user === 'string' ? v.user.slice(0, 256) : ''
    const pass = typeof v.pass === 'string' && v.pass.length <= 1024 ? v.pass : ''
    take()
    if (pass) {
      waiting = { url, user, pass, name: typeof v.name === 'string' ? v.name.slice(0, 120) : '', until: Date.now() + KEEP_MS }
      forget = setTimeout(take, KEEP_MS)
    }
    return url.href
  } catch {
    return null
  }
}

/** The same device: its host, and never from https down to http. */
const matches = (s: SignIn, u: URL): boolean => u.hostname === s.url.hostname && (u.protocol === 'https:' || (u.protocol === 'http:' && s.url.protocol === 'http:'))

/** The sign-in waiting for this address, handed out once. */
export function signInFor(address: string): Omit<SignIn, 'until' | 'url'> | null {
  const s = waiting
  if (!s || Date.now() > s.until || !URL.canParse(address) || !matches(s, new URL(address))) return null
  take()
  return { user: s.user, pass: s.pass, name: s.name }
}

/**
 * Runs in the page: fills the visible password box and the text box before it. "yes" when it did.
 * Some devices (CP Plus) use a plain text box that shows dots, empty it when it gets the focus and only take what
 * was typed when it loses it. So: focus first, then the text, then leave the box, each step exactly once.
 */
const fillScript = (host: string, user: string, pass: string): string => `(() => {
  if (location.hostname !== ${JSON.stringify(host)}) return 'no'
  const shown = (e) => e.offsetWidth > 0 && e.offsetHeight > 0 && !e.disabled && !e.readOnly
  const boxes = [...document.querySelectorAll('input')].filter(shown)
  const dots = (e) => !['', 'none'].includes(getComputedStyle(e).webkitTextSecurity || '')
  const at = boxes.findIndex((e) => e.type === 'password' || (e.type === 'text' && dots(e)))
  if (at < 0) return 'no'
  // Not "new Event": some device pages put something of their own under that name.
  const send = (e, how, bubbles) => {
    const ev = document.createEvent('Event')
    ev.initEvent(how, bubbles, false)
    e.dispatchEvent(ev)
  }
  // The browser itself sends focus and blur only while the window is in front.
  const move = (e, how) => {
    let sent = false
    const seen = () => { sent = true }
    e.addEventListener(how, seen, { once: true })
    e[how]()
    if (!sent) send(e, how, false)
  }
  const set = (e, v) => {
    if (document.activeElement === e) e.blur()
    move(e, 'focus')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v)
    for (const t of ['input', 'change']) send(e, t, true)
    move(e, 'blur')
  }
  const name = boxes.slice(0, at).reverse().find((e) => ['text', 'email', 'tel', ''].includes(e.type))
  if (name && ${JSON.stringify(user)}) set(name, ${JSON.stringify(user)})
  set(boxes[at], ${JSON.stringify(pass)})
  return 'yes'
})()`

/** Fills handed-over sign-ins into pages of these sessions (never private, proxy or Tor ones). */
export function setupSignIn(mayFill: (ses: Session) => boolean): void {
  app.on('web-contents-created', (_e, wc) => {
    wc.on('dom-ready', () => {
      if (waiting && mayFill(wc.session) && URL.canParse(wc.getURL()) && matches(waiting, new URL(wc.getURL()))) void fill(wc)
    })
  })
  // Devices that ask with the browser's own sign-in box (HTTP Basic or Digest).
  app.on('login', (event, wc, details, auth, callback) => {
    if (auth.isProxy || !wc || !waiting || !mayFill(wc.session)) return
    if (auth.host !== waiting.url.hostname) return
    const s = signInFor(details.url)
    if (!s) return
    event.preventDefault()
    callback(s.user, s.pass)
    note(wc, true, s.name)
  })
}

const note = (wc: WebContents, ok: boolean, name: string): void => {
  const host = wc.hostWebContents
  if (host && !host.isDestroyed()) host.send(BROWSER_IPC.signInNote, { webContentsId: wc.id, ok, name })
}

const filling = new WeakSet<WebContents>()

/** Many devices draw their sign-in page late, or in a frame: looks for the password box for a minute. */
async function fill(wc: WebContents): Promise<void> {
  if (filling.has(wc)) return
  filling.add(wc)
  const mine = waiting
  try {
    for (let i = 0; i < 120; i++) {
      if (!mine || waiting !== mine || wc.isDestroyed()) return
      const page = URL.canParse(wc.getURL()) ? new URL(wc.getURL()) : null
      if (!page || !matches(mine, page)) return
      for (const f of wc.mainFrame.framesInSubtree) {
        if (!URL.canParse(f.url) || !matches(mine, new URL(f.url))) continue
        const r = await f.executeJavaScript(fillScript(mine.url.hostname, mine.user, mine.pass)).catch(() => 'no')
        if (r !== 'yes') continue
        if (waiting === mine) take()
        note(wc, true, mine.name)
        return
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    note(wc, false, mine?.name ?? '')
  } finally {
    filling.delete(wc)
  }
}
