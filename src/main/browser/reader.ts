/**
 * Reader view, run in the page: finds the article and shows a plain copy of it over the page (run again: takes it
 * away). It stays in the page, so its pictures come over the tab's own road (proxy, Tor). The copy is built element by
 * element from a short list of harmless kinds: no scripts, forms or styles come along.
 */
export const READER = `(() => {
  const ID = 'auralis-reader'
  const old = document.getElementById(ID)
  if (old) { old.remove(); document.documentElement.style.overflow = old.dataset.overflow || ''; return 'off' }
  const BAD = /comment|sidebar|footer|related|share|social|promo|advert|\\bad-|cookie|consent|banner|menu|breadcrumb|newsletter|subscribe|recommend/i
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'NAV', 'ASIDE', 'FOOTER', 'FORM', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'CANVAS', 'TEMPLATE', 'DIALOG', 'VIDEO', 'AUDIO'])
  const KEEP = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'BLOCKQUOTE', 'PRE', 'CODE', 'FIGURE', 'FIGCAPTION', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'SUB', 'SUP', 'BR', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'CAPTION', 'KBD', 'MARK'])
  const kind = (e) => e.tagName.toUpperCase()
  const text = (e) => (e.innerText || '').trim()
  const seen = (e) => !e.checkVisibility || e.checkVisibility()
  const off = (e) => SKIP.has(kind(e)) || e.getAttribute('aria-hidden') === 'true' || !seen(e) || (BAD.test(e.className + ' ' + e.id) && kind(e) !== 'ARTICLE' && kind(e) !== 'MAIN' && !/article|content|story|post-body/i.test(e.className + ' ' + e.id))
  const score = new Map()
  const add = (e, n) => { if (e && e !== document.documentElement) score.set(e, (score.get(e) || 0) + n) }
  for (const p of document.querySelectorAll('p, pre, blockquote, [itemprop=articleBody] > div')) {
    if (!seen(p) || p.closest('nav, aside, footer, form, [role=navigation], [role=complementary]')) continue
    const t = text(p)
    if (t.length < 40) continue
    const n = 1 + t.split(',').length * 0.5 + Math.min(t.length / 100, 4)
    add(p.parentElement, n)
    add(p.parentElement?.parentElement, n / 2)
    add(p.parentElement?.parentElement?.parentElement, n / 4)
  }
  let best = null, top = 0
  for (const [e, n] of score) {
    const all = text(e).length || 1
    const links = [...e.querySelectorAll('a')].reduce((s, a) => s + text(a).length, 0)
    let v = n * Math.max(0, 1 - links / all)
    if (BAD.test(e.className + ' ' + e.id)) v *= 0.4
    if (/^(ARTICLE|MAIN)$/.test(kind(e)) || e.getAttribute('itemprop') === 'articleBody') v *= 1.4
    if (v > top) { best = e; top = v }
  }
  if (!best || text(best).length < 400) return 'none'
  // The article may be split over several parts next to each other.
  const whole = best.closest('article')
  if (whole && text(whole).length < text(best).length * 3) best = whole
  const make = (tag, props) => Object.assign(document.createElement(tag), props || {})
  const link = (u) => { try { const x = new URL(u, document.baseURI); return /^https?:$/.test(x.protocol) ? x.href : '' } catch { return '' } }
  const copy = (from, to) => {
    let loose = null
    const block = to.nodeName === 'DIV'
    for (const n of from.childNodes) {
      if (n.nodeType === 3) {
        if (!n.data.trim() && !loose && block) continue
        if (block) { if (!loose) to.append((loose = make('p'))); loose.append(n.data) } else to.append(n.data)
        continue
      }
      if (n.nodeType !== 1 || off(n)) continue
      const k = kind(n)
      const inline = /^(A|EM|STRONG|B|I|U|S|SUB|SUP|CODE|KBD|MARK|SPAN|BR|TIME|SMALL|ABBR|CITE|Q)$/.test(k)
      let into = to
      if (block && inline) { if (!loose) { if (k === 'BR') continue; to.append((loose = make('p'))) } into = loose } else loose = null
      if (k === 'IMG' || k === 'PICTURE') {
        const img = k === 'IMG' ? n : n.querySelector('img')
        const src = img && link(img.currentSrc || img.src || img.dataset.src || '')
        const r = img?.getBoundingClientRect()
        if (src && !(r.width && r.width < 80)) into.append(make('img', { src, alt: img.alt || '', loading: 'lazy' }))
      } else if (k === 'A') {
        const a = make('a', { href: link(n.getAttribute('href') || '') || '#' })
        copy(n, a)
        if (a.childNodes.length) into.append(a)
      } else if (KEEP.has(k)) {
        const c = make(k.toLowerCase())
        if (k !== 'BR' && k !== 'HR') copy(n, c)
        if (k === 'BR' || k === 'HR' || c.textContent.trim() || c.querySelector('img')) into.append(c)
      } else if (inline) copy(n, into)
      else { const d = make('div'); copy(n, d); if (d.childNodes.length) into.append(...(into.nodeName === 'DIV' ? d.childNodes : [d])) }
    }
  }
  const body = make('div')
  copy(best, body)
  const meta = (q) => document.querySelector(q)?.getAttribute('content')?.trim() || ''
  const heading = best.querySelector('h1') || document.querySelector('h1')
  const title = (heading && text(heading)) || meta('meta[property="og:title"]') || document.title
  for (const h of body.querySelectorAll('h1')) if (h.textContent.trim() === title) h.remove()
  const words = body.textContent.trim().split(/\\s+/).length
  const host = make('div', { id: ID })
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647'
  host.dataset.overflow = document.documentElement.style.overflow
  const root = host.attachShadow({ mode: 'open' })
  const css = new CSSStyleSheet()
  css.replaceSync(\`
    :host{--bg:#fbfaf7;--fg:#22211e;--dim:#6d6a63;--line:#dedbd3;--link:#2456b8}
    .page.dark{--bg:#17171c;--fg:#dcdbe2;--dim:#96949f;--line:#33323c;--link:#8fb4ff}
    .page{position:absolute;inset:0;overflow:auto;background:var(--bg);color:var(--fg);font:var(--size,19px)/1.7 Georgia,'Times New Roman',serif}
    .bar{position:sticky;top:0;display:flex;justify-content:flex-end;gap:6px;padding:10px 14px;font:13px 'Segoe UI',sans-serif}
    button{min-width:34px;height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit;cursor:pointer}
    button:focus-visible{outline:2px solid var(--link)}
    article{max-width:38em;margin:0 auto;padding:12px 24px 140px;overflow-wrap:break-word}
    h1{font-size:1.75em;line-height:1.25;margin:0 0 .4em}h2{font-size:1.35em}h3{font-size:1.15em}h2,h3,h4{line-height:1.3;margin:1.6em 0 .5em}
    .by{color:var(--dim);font:14px 'Segoe UI',sans-serif;margin:0 0 2em}
    a{color:var(--link)}img{display:block;max-width:100%;height:auto;margin:1.2em auto;border-radius:6px}figure{margin:1.6em 0}figcaption{color:var(--dim);font-size:.8em}
    blockquote{margin:1.4em 0;padding-left:1em;border-left:3px solid var(--line);color:var(--dim)}pre{overflow:auto;padding:12px;border:1px solid var(--line);border-radius:8px;font-size:.8em;line-height:1.5}
    table{border-collapse:collapse;display:block;overflow:auto;font-size:.85em}td,th{border:1px solid var(--line);padding:6px 10px;text-align:left}\`)
  root.adoptedStyleSheets = [css]
  const page = make('div', { className: 'page' + (matchMedia('(prefers-color-scheme: dark)').matches ? ' dark' : ''), tabIndex: -1 })
  const bar = make('div', { className: 'bar' })
  let size = 19
  const grow = (n) => { size = Math.min(30, Math.max(14, size + n)); page.style.setProperty('--size', size + 'px') }
  const close = () => { removeEventListener('keydown', esc, true); host.remove(); document.documentElement.style.overflow = host.dataset.overflow || '' }
  const esc = (e) => { if (!host.isConnected) removeEventListener('keydown', esc, true); else if (e.key === 'Escape') { e.stopPropagation(); close() } }
  const button = (label, name, act) => { const b = make('button', { textContent: label, title: name, onclick: act }); b.setAttribute('aria-label', name); bar.append(b) }
  button('A\\u2212', 'Smaller text', () => grow(-2))
  button('A+', 'Larger text', () => grow(2))
  button('\\u25D0', 'Light or dark', () => page.classList.toggle('dark'))
  button('Close', 'Close reader view (Esc)', close)
  const art = make('article')
  const by = [meta('meta[name=author]'), location.hostname.replace(/^www\\./, ''), Math.max(1, Math.round(words / 220)) + ' min'].filter(Boolean).join(' \\u00B7 ')
  art.append(make('h1', { textContent: title }), make('p', { className: 'by', textContent: by }), ...body.childNodes)
  page.append(bar, art)
  root.append(page)
  document.documentElement.append(host)
  document.documentElement.style.overflow = 'hidden'
  addEventListener('keydown', esc, true)
  page.focus()
  return 'on'
})()`
