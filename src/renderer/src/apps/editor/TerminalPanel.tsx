import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { useStore } from '../../store'
import { useEditor } from './editorStore'

interface Term {
  id: number
  title: string
  xterm: Terminal
  fit: FitAddon
  el: HTMLDivElement
  exited: boolean
}

const terms: Term[] = []
const subscribers = new Set<() => void>()
const changed = (): void => subscribers.forEach((s) => s())
let wired = false

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function theme(): Terminal['options']['theme'] {
  const dark = document.documentElement.dataset.theme !== 'light'
  return {
    background: cssVar('--bg-raised') || (dark ? '#15151f' : '#ffffff'),
    foreground: cssVar('--text') || (dark ? '#e8e8f0' : '#1c1c28'),
    cursor: cssVar('--accent') || '#7c6bff',
    selectionBackground: (cssVar('--accent') || '#7c6bff') + '55',
    ...(dark
      ? {}
      : { black: '#1c1c28', brightBlack: '#5c5c70', white: '#8a8aa0', brightWhite: '#5c5c70', yellow: '#a16207', brightYellow: '#a16207' })
  }
}

/** Main-process output goes to the right terminal; registered once per window. */
function wire(): void {
  if (wired) return
  wired = true
  window.facet.editor.term.onData((id, data) => terms.find((t) => t.id === id)?.xterm.write(data))
  window.facet.editor.term.onExit((id, code) => {
    const t = terms.find((x) => x.id === id)
    if (!t) return
    t.exited = true
    t.xterm.write(`\r\n\x1b[90m[Process exited with code ${code}. Press any key to close.]\x1b[0m\r\n`)
    changed()
  })
}

/** Starts a terminal in `cwd`; returns its id or an error message. */
export async function newTerminal(cwd: string): Promise<number | string> {
  wire()
  const s = useStore.getState().settings
  const el = document.createElement('div')
  el.className = 'term-host'
  const xterm = new Terminal({
    fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
    fontSize: Math.max(10, s.editorFontSize - 1),
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 10_000,
    theme: theme()
  })
  const fit = new FitAddon()
  xterm.loadAddon(fit)
  // Links open in Auralis, Facet's browser.
  xterm.loadAddon(new WebLinksAddon((_e, uri) => window.facet.openApp('browser', [uri])))
  const r = await window.facet.editor.term.create(cwd, 100, 24)
  if ('error' in r) {
    xterm.dispose()
    return r.error
  }
  const term: Term = { id: r.id, title: r.title, xterm, fit, el, exited: false }
  xterm.onData((d) => {
    if (term.exited) killTerminal(term.id)
    else window.facet.editor.term.input(term.id, d)
  })
  xterm.onResize(({ cols, rows }) => window.facet.editor.term.resize(term.id, cols, rows))
  // Ctrl+C copies when text is selected (otherwise it interrupts); Ctrl+V pastes.
  xterm.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    if (e.ctrlKey && !e.shiftKey && e.key === 'c' && xterm.hasSelection()) {
      navigator.clipboard.writeText(xterm.getSelection())
      xterm.clearSelection()
      return false
    }
    if (e.ctrlKey && (e.key === 'v' || (e.shiftKey && e.key === 'V'))) {
      navigator.clipboard.readText().then((t) => xterm.paste(t))
      return false
    }
    // Leave Devora's own shortcuts to Devora.
    if (e.ctrlKey && ['`', 'p', 'b', 'k', 's', ','].includes(e.key.toLowerCase()) && !e.altKey) return false
    return true
  })
  terms.push(term)
  changed()
  return term.id
}

export function killTerminal(id: number): void {
  const i = terms.findIndex((t) => t.id === id)
  if (i < 0) return
  const [t] = terms.splice(i, 1)
  window.facet.editor.term.kill(id)
  t.xterm.dispose()
  t.el.remove()
  changed()
}

export function refreshTerminalTheme(): void {
  for (const t of terms) t.xterm.options.theme = theme()
}

export const terminalCount = (): number => terms.length

/** The bottom panel. Terminals stay alive while it's hidden. */
export function TerminalPanel({ request }: { request: { cwd: string; n: number } | null }) {
  const open = useEditor((s) => s.panelOpen)
  const height = useEditor((s) => s.panelHeight)
  const root = useEditor((s) => s.root)
  const [, force] = useState(0)
  const [activeId, setActiveId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const s = (): void => force((n) => n + 1)
    subscribers.add(s)
    return () => {
      subscribers.delete(s)
    }
  }, [])

  const start = async (cwd: string): Promise<void> => {
    setError('')
    const r = await newTerminal(cwd)
    if (typeof r === 'string') setError(r)
    else setActiveId(r)
  }

  // Opening the panel with no terminal starts one in the folder.
  useEffect(() => {
    if (open && terms.length === 0) start(root ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // "Open in terminal" from the file tree.
  useEffect(() => {
    if (request) {
      useEditor.getState().setPanel(true)
      start(request.cwd)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  const active = terms.find((t) => t.id === activeId) ?? terms[terms.length - 1]

  // Show the active terminal's element and fit it to the panel.
  useEffect(() => {
    const h = host.current
    if (!h || !open || !active) return
    for (const t of terms) {
      if (!t.el.parentElement) {
        h.appendChild(t.el)
        t.xterm.open(t.el)
      }
      t.el.style.display = t === active ? 'block' : 'none'
    }
    const fit = (): void => {
      try {
        active.fit.fit()
      } catch {
        /* not laid out yet */
      }
    }
    requestAnimationFrame(fit)
    active.xterm.focus()
    const ro = new ResizeObserver(fit)
    ro.observe(h)
    return () => ro.disconnect()
  })

  // Close the panel when the last terminal is gone.
  useEffect(() => {
    if (open && terms.length === 0 && activeId !== null) {
      setActiveId(null)
      useEditor.getState().setPanel(false)
    }
  })

  return (
    <section className="panel" style={{ height, display: open ? 'flex' : 'none' }} aria-label="Terminal">
      <div
        className="panel-resize"
        onPointerDown={(e) => {
          const startY = e.clientY
          const startH = height
          const move = (ev: PointerEvent): void => useEditor.getState().setPanelHeight(startH + startY - ev.clientY)
          const up = (): void => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
          }
          window.addEventListener('pointermove', move)
          window.addEventListener('pointerup', up)
        }}
      />
      <div className="panel-head">
        <span className="panel-title">Terminal</span>
        <div className="term-tabs">
          {terms.map((t, i) => (
            <button key={t.id} className={`term-tab${t === active ? ' on' : ''}${t.exited ? ' dim' : ''}`} onClick={() => setActiveId(t.id)}>
              {i + 1}: {t.title}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="icon-btn small" title="New terminal (Ctrl+Shift+`)" aria-label="New terminal" onClick={() => start(root ?? '')}>
          <Plus size={15} />
        </button>
        <button className="icon-btn small" title="Kill terminal" aria-label="Kill terminal" disabled={!active} onClick={() => active && killTerminal(active.id)}>
          <Trash2 size={14} />
        </button>
        <button className="icon-btn small" title="Hide panel (Ctrl+`)" aria-label="Hide panel" onClick={() => useEditor.getState().setPanel(false)}>
          <X size={15} />
        </button>
      </div>
      {error && <div className="panel-error">{error}</div>}
      <div className="term-area" ref={host} />
    </section>
  )
}
