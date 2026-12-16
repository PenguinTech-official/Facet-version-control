import { useEffect, useRef, useState } from 'react'
import { CaseSensitive, ChevronDown, ChevronRight, Regex, WholeWord, X } from 'lucide-react'
import type { SearchFileResult } from '@shared/editor'
import { baseName, openFile } from './documents'
import { useEditor } from './editorStore'

interface Summary {
  files: number
  matches: number
  truncated: boolean
  error?: string
}

let counter = 0

/** Search in every file of the open folder. Results stream in while the search runs. */
export function SearchPanel({ focusKey }: { focusKey: number }) {
  const root = useEditor((s) => s.root)
  const [query, setQuery] = useState('')
  const [regex, setRegex] = useState(false)
  const [caseSensitive, setCase] = useState(false)
  const [wholeWord, setWhole] = useState(false)
  const [include, setInclude] = useState('')
  const [exclude, setExclude] = useState('')
  const [showGlobs, setShowGlobs] = useState(false)
  const [results, setResults] = useState<SearchFileResult[]>([])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [summary, setSummary] = useState<Summary | null>(null)
  const [running, setRunning] = useState(false)
  const current = useRef('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focusKey])

  useEffect(() => {
    const offResult = window.facet.editor.onSearchResult((id, batch) => {
      if (id === current.current) setResults((r) => [...r, ...batch])
    })
    const offDone = window.facet.editor.onSearchDone((id, s) => {
      if (id !== current.current) return
      setSummary(s)
      setRunning(false)
    })
    return () => {
      offResult()
      offDone()
    }
  }, [])

  // Search as you type, after a short pause.
  useEffect(() => {
    if (current.current) window.facet.editor.cancelSearch(current.current)
    current.current = ''
    setResults([])
    setSummary(null)
    if (!root || !query) {
      setRunning(false)
      return
    }
    const t = setTimeout(() => {
      const id = `s${++counter}`
      current.current = id
      setRunning(true)
      window.facet.editor.search(id, root, { query, regex, caseSensitive, wholeWord, include, exclude })
    }, 250)
    return () => clearTimeout(t)
  }, [root, query, regex, caseSensitive, wholeWord, include, exclude])

  if (!root) return <div className="side-empty">Open a folder to search in its files.</div>

  const rel = (p: string): string => p.slice(root.length).replace(/^[\\/]/, '')
  const dirOf = (p: string): string => rel(p).replace(/[\\/]?[^\\/]+$/, '')

  return (
    <div className="search-panel">
      <div className="search-box">
        <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search in files" spellCheck={false} />
        <button className={`icon-btn small${caseSensitive ? ' pressed' : ''}`} title="Match case" aria-pressed={caseSensitive} onClick={() => setCase(!caseSensitive)}>
          <CaseSensitive size={15} />
        </button>
        <button className={`icon-btn small${wholeWord ? ' pressed' : ''}`} title="Whole word" aria-pressed={wholeWord} onClick={() => setWhole(!wholeWord)}>
          <WholeWord size={15} />
        </button>
        <button className={`icon-btn small${regex ? ' pressed' : ''}`} title="Regular expression" aria-pressed={regex} onClick={() => setRegex(!regex)}>
          <Regex size={15} />
        </button>
      </div>
      <button className="link-btn" onClick={() => setShowGlobs(!showGlobs)}>
        {showGlobs ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Files to include or exclude
      </button>
      {showGlobs && (
        <div className="search-globs">
          <input value={include} onChange={(e) => setInclude(e.target.value)} placeholder="Include, e.g. *.ts, src/**" aria-label="Files to include" spellCheck={false} />
          <input value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder="Exclude, e.g. *.min.js" aria-label="Files to exclude" spellCheck={false} />
        </div>
      )}
      <div className="search-summary">
        {running && 'Searching…'}
        {summary?.error && <span className="error">{summary.error}</span>}
        {summary && !summary.error && (summary.matches ? `${summary.matches.toLocaleString()} results in ${results.length.toLocaleString()} files${summary.truncated ? ' (stopped at 10,000)' : ''}` : 'No results')}
      </div>
      <div className="search-results">
        {results.map((f) => {
          const shut = collapsed.has(f.path)
          return (
            <div key={f.path}>
              <button
                className="search-file"
                title={f.path}
                onClick={() => {
                  const next = new Set(collapsed)
                  if (shut) next.delete(f.path)
                  else next.add(f.path)
                  setCollapsed(next)
                }}
              >
                {shut ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                <span className="search-file-name">{baseName(f.path)}</span>
                <span className="dim">{dirOf(f.path)}</span>
                <span className="count">{f.matches.length}</span>
              </button>
              {!shut &&
                f.matches.slice(0, 200).map((m, i) => {
                  const start = m.at
                  const before = m.text.slice(0, start)
                  return (
                    <button key={i} className="search-match" onClick={() => openFile(f.path, { line: m.line, col: m.col, len: m.len })} title={`Line ${m.line}`}>
                      <span className="line-no">{m.line}</span>
                      <span className="match-text">
                        {before}
                        <mark>{m.text.slice(start, start + m.len)}</mark>
                        {m.text.slice(start + m.len)}
                      </span>
                    </button>
                  )
                })}
            </div>
          )
        })}
      </div>
      {query && (
        <button className="icon-btn small search-clear" onClick={() => setQuery('')} aria-label="Clear search">
          <X size={13} />
        </button>
      )}
    </div>
  )
}
