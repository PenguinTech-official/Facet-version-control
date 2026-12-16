import { useEffect, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { mediaUrl } from '@shared/media'
import { getDoc, openFile } from './documents'

marked.setOptions({ gfm: true, breaks: false })

const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '')

function resolve(base: string, rel: string): string {
  const parts = base.split(/[\\/]/)
  for (const seg of rel.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(decodeURIComponent(seg))
  }
  return parts.join('\\')
}

const isExternal = (href: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(href)

/** Live preview of a Markdown document. Rendered HTML is sanitized; scripts never run. */
export function MarkdownPreview({ tabId, path }: { tabId: string; path: string | null }) {
  const [html, setHtml] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const doc = getDoc(tabId)
    if (!doc) return
    let timer: NodeJS.Timeout | null = null
    const render = (): void => {
      const raw = marked.parse(doc.model.getValue(), { async: false }) as string
      const clean = DOMPurify.sanitize(raw, { USE_PROFILES: { html: true }, ADD_ATTR: ['target'] })
      setHtml(clean)
    }
    render()
    const sub = doc.model.onDidChangeContent(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(render, 150)
    })
    return () => {
      sub.dispose()
      if (timer) clearTimeout(timer)
    }
  }, [tabId])

  // Heading ids for in-page links (#installation), and local images through facet-media://.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const seen = new Map<string, number>()
    for (const h of el.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      const base = (h.textContent ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-')
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      h.id = n ? `${base}-${n}` : base
    }
    if (!path) return
    for (const img of el.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? ''
      if (!src || isExternal(src) || src.startsWith('//')) continue
      img.src = mediaUrl('file', resolve(dirOf(path), src.split(/[?#]/)[0]))
    }
  }, [html, path])

  return (
    <div
      ref={ref}
      className="md-preview"
      // Sanitized by DOMPurify above.
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a')
        if (!a) return
        e.preventDefault()
        const href = a.getAttribute('href') ?? ''
        if (href.startsWith('#')) {
          const id = decodeURIComponent(href.slice(1))
          ref.current?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'smooth' })
        } else if (/^https?:/i.test(href)) window.facet.openApp('browser', [href]) // opens in Auralis
        else if (!isExternal(href) && path) openFile(resolve(dirOf(path), href.split('#')[0]))
      }}
    />
  )
}
