import { app, webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron'
import { connect } from 'node:net'
import { BROWSER_IPC } from '@shared/browser'

/**
 * Sign-ins handed over by Netrix. Netrix opens facet-auralis://open?pipe=…&code=… ; the link holds no address and no
 * password, only where to ask: a pipe Netrix keeps open for a few seconds, which answers once to that code with the
 * device's address, user name and password. The sign-in goes to the first tab that shows that device and belongs to
 * that tab from then on: when the device signs out, the same sign-in boxes are filled again. It stays in this process's
 * memory until the tab is closed or sleeps, and is never written to disk or sent to the window's own UI.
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

/** What a look at a page found: no sign-in, one that was there already, or one that was just filled. */
type Look = { state: 'none' } | { state: 'here'; empty: boolean } | { state: 'filled'; box: string }

/**
 * Runs in the page: fills the visible password box and the text box before it. With "only", just the box it named
 * before is used: a camera's settings have password boxes too (mail, Wi-Fi), which must never get this password.
 * Some devices (CP Plus) use a plain text box that shows dots, empty it when it gets the focus and only take what
 * was typed when it loses it. So: focus first, then the text, then leave the box, each step exactly once.
 */
const fillScript = (host: string, only: string | null, sign: { user: string; pass: string } | null): string => `(() => {
  const none = { state: 'none' }
  if (location.hostname !== ${JSON.stringify(host)}) return none
  const shown = (e) => e.offsetWidth > 0 && e.offsetHeight > 0 && !e.disabled && !e.readOnly
  const boxes = [...document.querySelectorAll('input')].filter(shown)
  const dots = (e) => !['', 'none'].includes(getComputedStyle(e).webkitTextSecurity || '')
  const secret = (e) => e.type === 'password' || (e.type === 'text' && dots(e))
  // Which box this is: its page and its id, or its place when it has none that stays the same.
  const named = (e) => {
    let way = ''
    if (e.id && !/\\d{3}/.test(e.id)) way = '#' + e.id
    else for (let n = e; n && n !== document.body; n = n.parentElement) way = '>' + n.tagName + [...(n.parentElement?.children ?? [])].indexOf(n) + way
    return location.origin + location.pathname + ' ' + way
  }
  const only = ${JSON.stringify(only)}
  const at = boxes.findIndex((e) => secret(e) && (only === null || named(e) === only))
  if (at < 0) return none
  const sign = ${JSON.stringify(sign)}
  if (!sign) return { state: 'here', empty: !boxes[at].value && document.activeElement !== boxes[at] }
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
  const box = named(boxes[at])
  if (name && sign.user) set(name, sign.user)
  set(boxes[at], sign.pass)
  return { state: 'filled', box }
})()`

interface Held extends SignIn {
  /** The password box it was put in, once it was. Only that one is filled again. */
  box: string | null
  /** The frame it is in. */
  frame: number
  /** The sign-in boxes are on screen and filled (or changed by the user since): leave them alone. */
  shown: boolean
  filledAt: number
  /** When it was last given to a sign-in box of the browser's own (HTTP Basic or Digest). */
  answered: number
}

const held = new WeakMap<WebContents, Held>()

/** Fills handed-over sign-ins into pages of these sessions (never private, proxy or Tor ones). */
export function setupSignIn(mayFill: (ses: Session) => boolean): void {
  app.on('web-contents-created', (_e, wc) => {
    wc.on('dom-ready', () => {
      const url = wc.getURL()
      if (waiting && mayFill(wc.session) && URL.canParse(url) && matches(waiting, new URL(url))) hold(wc)
      const mine = held.get(wc)
      if (mine) mine.shown = false // a new page, so new boxes
    })
    // Some devices have their sign-in in a frame. Other frames reload all the time and don't matter.
    wc.on('did-frame-navigate', (_ev, _url, _code, _text, _main, processId, routingId) => {
      const mine = held.get(wc)
      if (mine && webFrameMain.fromId(processId, routingId)?.frameTreeNodeId === mine.frame) mine.shown = false
    })
  })
  // Devices that ask with the browser's own sign-in box (HTTP Basic or Digest).
  app.on('login', (event, wc, details, auth, callback) => {
    if (auth.isProxy || !wc || !mayFill(wc.session) || !URL.canParse(details.url)) return
    const url = new URL(details.url)
    if (waiting && auth.host === waiting.url.hostname && matches(waiting, url)) hold(wc)
    const mine = held.get(wc)
    if (!mine || auth.host !== mine.url.hostname || !matches(mine, url)) return
    // Asked again right after an answer: it was refused. Trying it over and over could lock the account.
    if (Date.now() - mine.answered < 30_000) {
      held.delete(wc)
      return
    }
    event.preventDefault()
    const first = mine.answered === 0
    mine.answered = Date.now()
    callback(mine.user, mine.pass)
    if (first) note(wc, true, mine.name)
  })
}

const note = (wc: WebContents, ok: boolean, name: string): void => {
  const host = wc.hostWebContents
  if (host && !host.isDestroyed()) host.send(BROWSER_IPC.signInNote, { webContentsId: wc.id, ok, name })
}

/** Gives the waiting sign-in to this tab, and watches the tab for the device's sign-in boxes while it's open. */
function hold(wc: WebContents): void {
  const s = waiting
  if (!s) return
  take()
  const watching = held.has(wc)
  held.set(wc, { ...s, box: null, frame: -1, shown: false, filledAt: 0, answered: 0 })
  if (!watching) void watch(wc)
}

/** Many devices draw their sign-in boxes late or in a frame, and draw them again without loading a page after a sign-out. */
async function watch(wc: WebContents): Promise<void> {
  let since = Date.now()
  let of: Held | undefined
  for (;;) {
    const mine = held.get(wc)
    if (!mine || wc.isDestroyed()) return
    if (mine !== of) [of, since] = [mine, Date.now()]
    const searching = !mine.box && !mine.answered
    if (searching && Date.now() - since > 60_000) {
      held.delete(wc)
      note(wc, false, mine.name)
      return
    }
    await look(wc, mine).catch(() => {}) // the page was just leaving
    await new Promise((r) => setTimeout(r, searching ? 500 : 1500))
  }
}

async function run(f: WebFrameMain, mine: Held, fill: boolean): Promise<Look> {
  const sign = fill ? { user: mine.user, pass: mine.pass } : null
  return (await f.executeJavaScript(fillScript(mine.url.hostname, mine.box, sign)).catch(() => ({ state: 'none' }))) as Look
}

async function look(wc: WebContents, mine: Held): Promise<void> {
  if (!URL.canParse(wc.getURL()) || !matches(mine, new URL(wc.getURL()))) return
  if (!mine.box && mine.answered) return // it signs in with the browser's own box
  let here = false
  for (const f of wc.mainFrame.framesInSubtree) {
    if (!URL.canParse(f.url) || !matches(mine, new URL(f.url))) continue
    const seen = await run(f, mine, false)
    if (seen.state === 'none') continue
    here = true
    // Some pages empty their boxes just after showing them.
    const emptied = mine.shown && seen.state === 'here' && seen.empty && Date.now() - mine.filledAt < 5000
    if (mine.shown && !emptied) break
    const r = await run(f, mine, true)
    if (r.state === 'filled') {
      mine.box ??= r.box
      mine.frame = f.frameTreeNodeId
      if (!emptied) mine.filledAt = Date.now() // once more, not for ever
      note(wc, true, mine.name)
    } else here = false
    break
  }
  mine.shown = here
}
