import { useEffect, useMemo, useRef, useState } from 'react'
import { File, Search } from 'lucide-react'
import { KIND_COLOR, KIND_ICON, kindOf } from '../../components/fileTypes'
import { baseName, openFile } from './documents'
import { useEditor } from './editorStore'

let fileList: { root: string; files: string[] } | null = null

/** Forgets the cached file list (after files are added or removed). */
export function invalidateFileList(): void {
  fileList = null
}

/** Scores a file for a query: consecutive letters and matches in the file name count most. */
function score(query: string, path: string, name: string): number {
  const q = query.toLowerCase()
  const n = name.toLowerCase()
  if (n === q) return 1000
  if (n.startsWith(q)) return 800 - n.length
  const i = n.indexOf(q)
  if (i >= 0) return 600 - i - n.length
  // Letters in order anywhere in the path.
  const p = path.toLowerCase()
  let at = 0
  let s = 0
  let run = 0
  for (const ch of q) {
    if (ch === ' ') continue
    const found = p.indexOf(ch, at)
    if (found < 0) return -1
    run = found === at ? run + 1 : 0
    s += 1 + run * 2
    at = found + 1
  }
  return s - p.length / 50
}

/** Ctrl+P: open any file in the folder by typing part of its name. */
export function QuickOpen() {
  const open = useEditor((s) => s.quickOpen)
  const root = useEditor((s) => s.root)
  const recentTabs = useEditor((s) => s.tabs)
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
    setTimeout(() => input.current?.focus(), 0)
    if (!root) return setFiles([])
    if (fileList?.root === root) return setFiles(fileList.files)
    setLoading(true)
    window.facet.editor.listFiles(root).then((f) => {
      fileList = { root, files: f }
      setFiles(f)
      setLoading(false)
    })
  }, [open, root])

  const results = useMemo(() => {
    const rel = (p: string): string => (root ? p.slice(root.length).replace(/^[\\/]/, '') : p)
    if (!query.trim()) {
      // Open tabs first, then the rest of the folder.
      const opened = recentTabs.filter((t) => t.path).map((t) => t.path!)
      const rest = files.filter((f) => !opened.some((o) => o.toLowerCase() === f.toLowerCase()))
      return [...opened, ...rest].slice(0, 60).map((p) => ({ path: p, rel: rel(p) }))
    }
    const q = query.trim().replace(/\\/g, '/')
    return files
      .map((p) => {
        const r = rel(p).replace(/\\/g, '/')
        return { path: p, rel: rel(p), s: score(q, r, baseName(p)) }
      })
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 60)
  }, [query, files, root, recentTabs])

  useEffect(() => {
    list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  if (!open) return null
  const close = (): void => useEditor.getState().setQuickOpen(false)
  const pick = (i: number): void => {
    const r = results[i]
    if (!r) return
    close()
    // "file.ts:42" jumps to a line.
    const line = /:(\d+)$/.exec(query)?.[1]
    openFile(r.path, line ? { line: Number(line) } : undefined)
  }

  return (
    <div className="palette-backdrop" onMouseDown={close}>
      <div className="palette" role="dialog" aria-label="Go to file" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={16} />
          <input
            ref={input}
            value={query}
            placeholder={root ? 'Go to file by name (add :line to jump to a line)' : 'Open a folder first to search its files'}
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setIndex((i) => Math.min(results.length - 1, i + 1))
              else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1))
              else if (e.key === 'Enter') pick(index)
              else if (e.key === 'Escape') close()
              else return
              e.preventDefault()
              e.stopPropagation()
            }}
          />
        </div>
        <div className="palette-list" ref={list}>
          {loading && <div className="palette-empty">Listing files…</div>}
          {!loading && results.length === 0 && <div className="palette-empty">{root ? 'No matching files' : 'No folder is open'}</div>}
          {results.map((r, i) => {
            const k = kindOf({ isDir: false, ext: r.path.split('.').pop()?.toLowerCase() ?? '' })
            const Icon = KIND_ICON[k] ?? File
            return (
              <button key={r.path} className={`palette-item${i === index ? ' selected' : ''}`} onMouseMove={() => setIndex(i)} onClick={() => pick(i)}>
                <Icon size={16} color={KIND_COLOR[k]} />
                <span className="palette-label">{baseName(r.path)}</span>
                <span className="palette-group">{r.rel.replace(/[\\/]?[^\\/]+$/, '')}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
