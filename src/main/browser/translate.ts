import type { WebContents } from 'electron'
import { canTranslate, translateLanguage } from '@shared/browser'

/**
 * Translates a page where it stands. Its text goes to Google (only once you choose Translate, without cookies or the page's
 * address, over the tab's own road: proxy, Tor) and comes back into the same places. Text the page adds later follows.
 */

const WORLD = 997 // its own world: the page's scripts can't see or change this
const MAX_CHARS = 400_000 // per page: a feed that never ends stops here
const BATCH_CHARS = 6000
const BATCH_GROUPS = 120

/** Finds the text, a sentence with its links as one group, and puts the translations in. */
const PAGE = `(() => {
  if (globalThis.auralisTranslate) globalThis.auralisTranslate.undo()
  const SKIP = 'script,style,noscript,code,pre,kbd,samp,textarea,svg,math,[contenteditable=""],[contenteditable=true],[translate=no],.notranslate'
  const before = new Map(), after = new WeakMap(), queued = new Set(), groups = []
  let wake = null, timer = 0, stopped = false, first = 0
  const roots = new Set()
  const block = (e) => { while (e.parentElement && getComputedStyle(e).display.startsWith('inline')) e = e.parentElement; return e }
  const usable = (n) => n.parentElement && n.isConnected && /\\p{L}/u.test(n.data) && !n.parentElement.closest(SKIP) && after.get(n) !== n.data
  const scan = (root) => {
    if (root.nodeType === 3) { if (usable(root)) queued.add(root); return }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return
    const w = document.createTreeWalker(root, 5)
    for (let n = w.currentNode; n; n = w.nextNode()) {
      if (n.nodeType === 3) { if (usable(n)) queued.add(n) }
      else if (n.shadowRoot && !roots.has(n.shadowRoot)) { watch(n.shadowRoot); scan(n.shadowRoot) }
    }
  }
  const seen = new MutationObserver((list) => {
    for (const m of list) { if (m.type === 'characterData') scan(m.target); else for (const n of m.addedNodes) scan(n) }
    if (queued.size && wake && !timer) timer = setTimeout(() => { timer = 0; const w = wake; wake = null; w && w(next()) }, 350)
  })
  const watch = (r) => { roots.add(r); seen.observe(r, { subtree: true, childList: true, characterData: true }) }
  const next = () => {
    const out = []
    let block0 = null, group = null
    let nodes = 0
    for (const n of queued) {
      if (out.length >= 900 || (first && nodes++ === first)) break
      queued.delete(n)
      if (!usable(n)) continue
      const b = block(n.parentElement)
      if (b !== block0 || group.length >= 40) { block0 = b; group = []; groups.push(group); out.push({ id: groups.length - 1, texts: [] }) }
      group.push(n)
      out[out.length - 1].texts.push(n.data)
    }
    first = 0
    return out
  }
  globalThis.auralisTranslate = {
    take: () => stopped ? null : queued.size ? next() : new Promise((r) => (wake = r)),
    put: (list) => {
      for (const { id, texts } of list) (groups[id] || []).forEach((n, i) => {
        if (stopped || texts[i] === undefined || !n.isConnected) return
        const own = n.data
        if (!before.has(n)) before.set(n, own)
        n.data = own.match(/^\\s*/)[0] + texts[i].trim() + own.match(/\\s*$/)[0]
        after.set(n, n.data)
      })
    },
    undo: () => {
      stopped = true
      seen.disconnect()
      if (wake) wake(null)
      for (const [n, text] of before) if (after.get(n) === n.data) n.data = text
      delete globalThis.auralisTranslate
    }
  }
  watch(document.documentElement)
  scan(document.body || document.documentElement)
  // What you see first, then the rest of the page, then what is hidden (menus).
  const rank = new Map()
  const place = (n) => {
    const b = block(n.parentElement)
    if (!rank.has(b)) { const q = b.getBoundingClientRect(); rank.set(b, !q.width || !q.height || !b.checkVisibility({ visibilityProperty: true }) ? 2 : q.bottom > 0 && q.top < innerHeight ? 0 : 1) }
    return rank.get(b)
  }
  const all = [...queued]
  queued.clear()
  for (const want of [0, 1, 2]) for (const n of all) if (place(n) === want) queued.add(n)
  first = all.filter((n) => place(n) === 0).length
  return queued.size
})()`

interface Group {
  id: number
  texts: string[]
}

const inPage = (wc: WebContents, code: string): Promise<unknown> => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }])
const encode = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const decode = (s: string): string =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&#(x?)([0-9a-f]{1,6});/gi, (_, hex: string, n: string) => {
      const code = parseInt(n, hex ? 16 : 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&')

/** Google moves the numbered pieces of a sentence around; what falls between two of them stays with the one before. */
function pieces(html: string, count: number): string[] {
  const out = Array<string>(count).fill('')
  let at = 0
  for (const m of html.matchAll(/<a i=(\d+)>|<\/a>|([^<]+)/g)) {
    if (m[1] !== undefined) at = Math.min(Number(m[1]), count - 1)
    else if (m[2]) out[at] += m[2]
  }
  return out.map(decode)
}

/** Answers with the language it found. */
async function translateBatch(wc: WebContents, groups: Group[], to: string): Promise<string> {
  const body = new URLSearchParams()
  for (const g of groups) body.append('q', g.texts.length === 1 ? encode(g.texts[0]!) : g.texts.map((t, i) => `<a i=${i}>${encode(t)}</a>`).join(''))
  const r = await wc.session.fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=${encodeURIComponent(to)}&format=html`, {
    method: 'POST',
    body: body.toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    credentials: 'omit',
    signal: AbortSignal.timeout(20_000)
  })
  if (!r.ok) throw new Error(`Google Translate answered ${r.status}`)
  const got = (await r.json()) as [string, string][]
  if (!Array.isArray(got) || got.length !== groups.length) throw new Error('Google Translate gave an unexpected answer')
  const put = groups.map((g, i) => {
    const text = String(got[i]![0])
    return { id: g.id, texts: g.texts.length === 1 ? [decode(text)] : pieces(text, g.texts.length) }
  })
  await inPage(wc, `globalThis.auralisTranslate?.put(${JSON.stringify(put)})`)
  return String(got[0]![1])
}

/** Translates these pieces of text, six requests at a time. Answers with the language of most of them. */
async function translateAll(wc: WebContents, groups: Group[], to: string): Promise<string> {
  const batches: Group[][] = []
  let size = Infinity
  for (const g of groups) {
    const n = g.texts.reduce((sum, t) => sum + t.length + 12, 0)
    if (size + n > BATCH_CHARS || batches[batches.length - 1]!.length >= BATCH_GROUPS) {
      batches.push([])
      size = 0
    }
    batches[batches.length - 1]!.push(g)
    size += n
  }
  const found: string[] = []
  const worker = async (): Promise<void> => {
    for (let b = batches.shift(); b; b = batches.shift()) found.push(await translateBatch(wc, b, to))
  }
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()])
  const count = (l: string): number => found.filter((x) => x === l).length
  return found.sort((a, b) => count(b) - count(a))[0] ?? ''
}

export async function translatePage(wc: WebContents, language: string): Promise<string> {
  if (!canTranslate(wc.getURL())) return "Google can't translate this page: its address is on your own network or PC."
  const to = translateLanguage(language)
  if (!(await inPage(wc, PAGE))) return 'There is no text on this page to translate.'
  let left = MAX_CHARS
  const step = async (): Promise<string | null> => {
    const groups = (await inPage(wc, 'globalThis.auralisTranslate?.take() ?? null')) as Group[] | null
    if (!groups || left <= 0) return null
    left -= groups.reduce((sum, g) => sum + g.texts.reduce((n, t) => n + t.length, 0), 0)
    return translateAll(wc, groups, to)
  }
  try {
    const from = await step()
    if (from?.split('-')[0] === to.split('-')[0]) {
      await showOriginal(wc)
      return `This page is already in ${new Intl.DisplayNames(['en'], { type: 'language' }).of(to) ?? 'your language'}.`
    }
  } catch (err) {
    console.error('[translate]', err)
    await showOriginal(wc).catch(() => undefined)
    return "Google Translate didn't answer. Try again in a moment."
  }
  void (async () => {
    while (!wc.isDestroyed() && (await step()) !== null);
  })().catch(() => undefined) // the page is gone, or Google had enough: what is translated stays
  return ''
}

export const showOriginal = (wc: WebContents): Promise<unknown> => inPage(wc, 'globalThis.auralisTranslate?.undo()')
