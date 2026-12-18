import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { ChevronLeft, ChevronRight, SquareArrowOutUpRight, X } from 'lucide-react'
import { formatSize, type FileEntry } from '@shared/fs'
import { OFFICE_EXTS, type OfficePreview } from '@shared/office'
import { mediaUrl } from '@shared/media'
import { KIND_COLOR, KIND_ICON, kindOf, typeLabel } from './fileTypes'
import { isModel } from './modelExts'
import { ArchiveTree, HexView, looksBinary } from './Previews'

/** three.js loads only when a model is opened. */
const ModelView = lazy(() => import('./ModelView'))

const isMarkdown = (name: string): boolean => /\.(md|markdown|mdown|mkd)$/i.test(name)
const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '')

/** A Markdown file as a page: sanitized (no scripts), local images from its folder, no remote images. */
function MarkdownLook({ text, path }: { text: string; path: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true }) as string, { USE_PROFILES: { html: true } }), [text])
  useEffect(() => {
    for (const img of ref.current?.querySelectorAll('img') ?? []) {
      const src = img.getAttribute('src') ?? ''
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src)) img.remove() // a preview shouldn't fetch from the web
      else if (src) img.src = mediaUrl('file', dirOf(path) + '\\' + decodeURIComponent(src.split(/[?#]/)[0]).replace(/\//g, '\\'))
    }
  }, [html, path])
  return (
    <div
      ref={ref}
      className="md-preview ql-markdown"
      // Sanitized by DOMPurify above.
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a')
        if (!a) return
        e.preventDefault()
        const href = a.getAttribute('href') ?? ''
        if (href.startsWith('#')) ref.current?.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)?.scrollIntoView()
        else if (/^https?:/i.test(href)) window.facet.openApp('browser', [href]) // opens in Auralis
      }}
    />
  )
}

/**
 * Previews of Office files (a document, a sheet, slides) and fonts, used by Quick Look (Space) and, smaller, by the
 * side preview. The text and structure come from main/office.ts; pictures and formatting are left out.
 */

export const isOffice = (e: Pick<FileEntry, 'ext' | 'isDir'>): boolean => !e.isDir && (OFFICE_EXTS as readonly string[]).includes(e.ext)
export const isFont = (e: Pick<FileEntry, 'ext' | 'isDir'>): boolean => !e.isDir && kindOf(e) === 'font'

export function OfficeView({ path, compact, page, onPages }: { path: string; compact?: boolean; page?: number; onPages?(n: number): void }) {
  const [data, setData] = useState<OfficePreview | null>(null)
  const [sheet, setSheet] = useState(0)
  useEffect(() => {
    let live = true
    setData(null)
    window.facet.office.preview(path, sheet).then((d) => {
      if (!live) return
      setData(d)
      if (d.kind === 'slides') onPages?.(d.slides.length)
      else onPages?.(0)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, sheet])
  useEffect(() => setSheet(0), [path])

  if (!data) return <div className="ql-loading">Reading…</div>
  if (data.kind === 'error') return <div className="ql-error">{data.error}</div>

  if (data.kind === 'doc') {
    const blocks = compact ? data.blocks.slice(0, 40) : data.blocks
    return (
      <div className={`ql-doc${compact ? ' compact' : ''}`}>
        <article className="ql-page">
          {blocks.length === 0 && <p className="dim">This document has no text.</p>}
          {blocks.map((b, i) =>
            b.style === 'title' ? (
              <h1 key={i}>{b.text}</h1>
            ) : b.style === 'h1' ? (
              <h2 key={i}>{b.text}</h2>
            ) : b.style === 'h2' || b.style === 'h3' ? (
              <h3 key={i}>{b.text}</h3>
            ) : b.style === 'li' ? (
              <p key={i} className="li">
                {b.text}
              </p>
            ) : (
              <p key={i}>{b.text}</p>
            )
          )}
          {(data.truncated || blocks.length < data.blocks.length) && <p className="dim">…</p>}
        </article>
      </div>
    )
  }

  if (data.kind === 'sheet') {
    const cols = Math.max(1, ...data.rows.map((r) => r.length))
    const rows = compact ? data.rows.slice(0, 30) : data.rows
    const letter = (n: number): string => (n >= 26 ? letter(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26))
    return (
      <div className={`ql-sheet${compact ? ' compact' : ''}`}>
        <div className="ql-sheet-grid">
          <table>
            <thead>
              <tr>
                <th />
                {Array.from({ length: Math.min(cols, compact ? 8 : 40) }, (_, c) => (
                  <th key={c}>{letter(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <th>{i + 1}</th>
                  {Array.from({ length: Math.min(cols, compact ? 8 : 40) }, (_, c) => (
                    <td key={c} className={/^-?[\d.,]+%?$/.test(r[c] ?? '') ? 'num' : ''}>
                      {r[c] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.sheets.length > 1 && (
          <div className="ql-sheet-tabs" role="tablist" aria-label="Sheets">
            {data.sheets.map((name, i) => (
              <button key={i} role="tab" aria-selected={i === data.sheet} className={i === data.sheet ? 'on' : ''} onClick={() => setSheet(i)}>
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  // Slides: one at a time in Quick Look (← →), the first one in the side preview.
  const i = Math.min(page ?? 0, data.slides.length - 1)
  const s = data.slides[i]
  if (!s) return <div className="ql-error">This presentation has no slides.</div>
  return (
    <div className={`ql-slides${compact ? ' compact' : ''}`}>
      <div className="ql-slide">
        {s.title && <h2>{s.title}</h2>}
        {s.lines.map((l, n) => (
          <p key={n}>{l}</p>
        ))}
      </div>
    </div>
  )
}

const SAMPLE = 'The quick brown fox jumps over the lazy dog'

export function FontView({ path, compact }: { path: string; compact?: boolean }) {
  const [family, setFamily] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    setFamily(null)
    setFailed(false)
    const name = `vexa-font-${Math.random().toString(36).slice(2)}`
    const face = new FontFace(name, `url("${mediaUrl('file', path)}")`)
    face
      .load()
      .then((f) => {
        if (!live) return
        document.fonts.add(f)
        setFamily(name)
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
      document.fonts.delete(face)
    }
  }, [path])
  if (failed) return <div className="ql-error">This font couldn’t be read.</div>
  if (!family) return <div className="ql-loading">Loading font…</div>
  return (
    <div className={`ql-font${compact ? ' compact' : ''}`} style={{ fontFamily: `"${family}"` }}>
      <div className="ql-font-abc">
        ABCDEFGHIJKLMNOPQRSTUVWXYZ
        <br />
        abcdefghijklmnopqrstuvwxyz
        <br />
        0123456789 &amp;?!@(.,;:)
      </div>
      {(compact ? [16, 28] : [14, 20, 28, 40, 64]).map((px) => (
        <div key={px} className="ql-font-line" style={{ fontSize: px }}>
          <span className="ql-font-px">{px}</span>
          {SAMPLE}
        </div>
      ))}
    </div>
  )
}

interface QuickLookProps {
  entries: FileEntry[]
  index: number
  /** A real file for the entry (inside an archive: an extracted copy). */
  resolve(e: FileEntry): Promise<string | null>
  onIndex(i: number): void
  onClose(): void
  onOpen(e: FileEntry): void
}

/** Space in Vexa: a large preview over the list. ↑ ↓ go through the files, ← → through slides, Space or Esc closes. */
export function QuickLook({ entries, index, resolve, onIndex, onClose, onOpen }: QuickLookProps) {
  const entry = entries[index]
  const [real, setReal] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [pages, setPages] = useState(0)
  const [folder, setFolder] = useState<{ size: number; items: number } | null>(null)
  const kind = entry ? kindOf(entry) : 'other'
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setReal(null)
    setText(null)
    setPage(0)
    setPages(0)
    setFolder(null)
    if (!entry) return
    let live = true
    if (entry.isDir) {
      window.facet.fs.folderSize(entry.path).then((f) => live && setFolder(f))
      return
    }
    void resolve(entry).then((p) => {
      if (!live || !p) return
      setReal(p)
      if (kind === 'code' || (kind === 'text' && !isOffice(entry)) || (kind === 'sheet' && !isOffice(entry)) || (kind === 'other' && entry.size < 1024 * 1024))
        window.facet.fs.readText(p, 256 * 1024).then((t) => live && setText(t ? t.text + (t.truncated ? '\n…' : '') : null))
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.path])

  useEffect(() => boxRef.current?.focus(), [])

  // Its own keys, while open (the file list gives them up: see the pane's key handler).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.defaultPrevented) return
      const k = ev.key
      let used = true
      if (k === ' ' || k === 'Escape') onClose()
      else if (k === 'ArrowDown') onIndex(Math.min(entries.length - 1, index + 1))
      else if (k === 'ArrowUp') onIndex(Math.max(0, index - 1))
      else if (k === 'ArrowRight') pages > 1 ? setPage((p) => Math.min(pages - 1, p + 1)) : onIndex(Math.min(entries.length - 1, index + 1))
      else if (k === 'ArrowLeft') pages > 1 ? setPage((p) => Math.max(0, p - 1)) : onIndex(Math.max(0, index - 1))
      else if (k === 'Enter' && entry) onOpen(entry)
      else used = false
      if (used) {
        ev.preventDefault()
        ev.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [entries.length, index, pages, entry, onClose, onIndex, onOpen])

  if (!entry) return null
  const Icon = KIND_ICON[kind]
  let body: React.ReactNode
  if (entry.isDir) body = <div className="ql-icon"><Icon size={96} color={KIND_COLOR[kind]} strokeWidth={1.1} /><p>{folder ? `${folder.items.toLocaleString()} items · ${formatSize(folder.size)}` : 'Counting…'}</p></div>
  else if (!real) body = <div className="ql-loading">Opening…</div>
  else if (isOffice(entry)) body = <OfficeView path={real} page={page} onPages={setPages} />
  else if (kind === 'font') body = <FontView path={real} />
  else if (kind === 'image') body = <img className="ql-image" src={mediaUrl('file', real)} alt={entry.name} />
  else if (kind === 'video') body = <video className="ql-media" src={mediaUrl('file', real)} controls autoPlay />
  else if (kind === 'audio') body = <audio className="ql-audio" src={mediaUrl('file', real)} controls autoPlay />
  else if (isModel(entry.name))
    body = (
      <Suspense fallback={<div className="ql-loading">Opening…</div>}>
        <ModelView path={real} />
      </Suspense>
    )
  else if (kind === 'archive') body = <ArchiveTree path={real} archiveSize={entry.size} />
  else if (text !== null && looksBinary(text)) body = <HexView path={real} />
  else if (text !== null && isMarkdown(entry.name)) body = <MarkdownLook text={text} path={real} />
  else if (kind === 'pdf') body = <iframe className="ql-pdf" src={`${mediaUrl('file', real)}#toolbar=0&navpanes=0`} title={entry.name} />
  else if (text !== null) body = <pre className="ql-text">{text}</pre>
  else body = <HexView path={real} />

  return (
    <div className="quicklook-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="quicklook" role="dialog" aria-label={`Quick Look: ${entry.name}`} tabIndex={-1} ref={boxRef}>
        <header className="ql-head">
          <Icon size={16} color={KIND_COLOR[kind]} />
          <span className="ql-name" title={entry.path}>
            {entry.name}
          </span>
          <span className="ql-meta">
            {typeLabel(entry)}
            {!entry.isDir && ` · ${formatSize(entry.size)}`}
          </span>
          <span className="spacer" />
          {pages > 1 && (
            <span className="ql-pager">
              <button className="icon-btn" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label="Previous slide (Left)">
                <ChevronLeft size={15} />
              </button>
              Slide {page + 1} of {pages}
              <button className="icon-btn" onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} aria-label="Next slide (Right)">
                <ChevronRight size={15} />
              </button>
            </span>
          )}
          <span className="ql-count">
            {index + 1} of {entries.length}
          </span>
          <button className="btn small" onClick={() => onOpen(entry)} title="Open (Enter)">
            <SquareArrowOutUpRight size={13} /> Open
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Close (Space or Esc)" title="Close (Space or Esc)">
            <X size={16} />
          </button>
        </header>
        <div className="ql-body">{body}</div>
        <footer className="ql-foot">↑ ↓ other files{pages > 1 ? ' · ← → slides' : ''} · Enter opens · Space closes</footer>
      </div>
    </div>
  )
}
