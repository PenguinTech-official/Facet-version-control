import { useMemo, useState } from 'react'
import { ArrowRight, TriangleAlert } from 'lucide-react'
import type { FileEntry } from '@shared/fs'

/**
 * Batch rename (option A: rules with a preview). F2 with several items selected. Find and replace (text or a
 * pattern), change case, number the items, add their date, change the extension; the preview shows every old and
 * new name and marks names that clash or aren't allowed. Renaming goes through temporary names, so swaps work.
 */

type CaseMode = 'keep' | 'lower' | 'upper' | 'title'
type NumberMode = 'off' | 'replace' | 'prefix' | 'suffix'
type DateMode = 'off' | 'prefix' | 'suffix'

interface Rules {
  find: string
  replace: string
  regex: boolean
  matchCase: boolean
  caseMode: CaseMode
  number: NumberMode
  base: string
  start: number
  digits: number
  date: DateMode
  ext: string
  changeExt: boolean
}

const START: Rules = { find: '', replace: '', regex: false, matchCase: false, caseMode: 'keep', number: 'off', base: '', start: 1, digits: 2, date: 'off', ext: '', changeExt: false }
const BAD = /[<>:"/\\|?*\x00-\x1f]/

function splitName(name: string, isDir: boolean): [string, string] {
  if (isDir) return [name, '']
  const i = name.lastIndexOf('.')
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, '']
}

const pad = (n: number, d: number): string => String(n).padStart(d, '0')
const isoDate = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`
}
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function apply(e: FileEntry, i: number, r: Rules, re: RegExp | null): string {
  let [stem, ext] = splitName(e.name, e.isDir)
  if (re) stem = stem.replace(re, r.replace)
  if (r.caseMode === 'lower') stem = stem.toLowerCase()
  else if (r.caseMode === 'upper') stem = stem.toUpperCase()
  else if (r.caseMode === 'title') stem = stem.toLowerCase().replace(/(^|[\s_\-.(])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase())
  const num = pad(r.start + i, r.digits)
  if (r.number === 'replace') stem = `${r.base}${r.base && !/[\s_-]$/.test(r.base) ? ' ' : ''}${num}`
  else if (r.number === 'prefix') stem = `${num} ${stem}`
  else if (r.number === 'suffix') stem = `${stem} ${num}`
  if (r.date === 'prefix') stem = `${isoDate(e.modified)} ${stem}`
  else if (r.date === 'suffix') stem = `${stem} ${isoDate(e.modified)}`
  if (r.changeExt && !e.isDir) ext = r.ext.trim() ? `.${r.ext.trim().replace(/^\.+/, '')}` : ''
  return (stem + ext).trim()
}

export function BatchRename({ items, others, onClose, onDone }: { items: FileEntry[]; others: string[]; onClose(): void; onDone(pairs: [string, string][], errors: string[]): void }) {
  const [r, setR] = useState<Rules>(START)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof Rules>(k: K, v: Rules[K]): void => setR((x) => ({ ...x, [k]: v }))

  const { rows, reError } = useMemo(() => {
    let re: RegExp | null = null
    let reError = ''
    if (r.find) {
      try {
        re = new RegExp(r.regex ? r.find : escapeRe(r.find), r.matchCase ? 'g' : 'gi')
      } catch {
        reError = "That pattern isn't valid."
      }
    }
    const names = items.map((e, i) => apply(e, i, r, re))
    // Names that would clash: with each other, or with items in the folder that aren't being renamed.
    const taken = new Set(others.map((n) => n.toLowerCase()))
    const count = new Map<string, number>()
    for (const n of names) count.set(n.toLowerCase(), (count.get(n.toLowerCase()) ?? 0) + 1)
    const rows = items.map((e, i) => {
      const n = names[i]
      const problem = !n
        ? 'empty'
        : BAD.test(n) || /[. ]$/.test(n)
          ? 'not allowed'
          : (count.get(n.toLowerCase()) ?? 0) > 1 || (taken.has(n.toLowerCase()) && n.toLowerCase() !== e.name.toLowerCase())
            ? 'taken'
            : ''
      return { e, name: n, changed: n !== e.name, problem }
    })
    return { rows, reError }
  }, [items, others, r])

  const changed = rows.filter((x) => x.changed)
  const problems = rows.filter((x) => x.problem)
  const ready = !busy && !reError && changed.length > 0 && problems.length === 0

  const run = async (): Promise<void> => {
    setBusy(true)
    const dirOf = (p: string): string => p.slice(0, p.length - p.split(/[\\/]/).pop()!.length)
    const pairs: [string, string][] = []
    const errors: string[] = []
    // First to temporary names, then to the new ones: "a"→"b" and "b"→"a" in one go works.
    const stage: { from: string; temp: string; final: string; name: string }[] = []
    let n = 0
    for (const x of changed) {
      const temp = `${x.e.name}.~facet${Date.now().toString(36)}${n++}`
      const res = await window.facet.fs.rename(x.e.path, temp)
      if (res.ok) stage.push({ from: x.e.path, temp: res.paths?.[0] ?? dirOf(x.e.path) + temp, final: x.name, name: x.e.name })
      else errors.push(x.e.name)
    }
    for (const st of stage) {
      const res = await window.facet.fs.rename(st.temp, st.final)
      if (res.ok) pairs.push([st.from, res.paths?.[0] ?? dirOf(st.from) + st.final])
      else {
        errors.push(st.name)
        await window.facet.fs.rename(st.temp, st.name) // back to what it was
      }
    }
    setBusy(false)
    onDone(pairs, errors)
  }

  const field = (label: string, el: React.ReactNode) => (
    <label className="br-field">
      <span>{label}</span>
      {el}
    </label>
  )

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal br-modal" role="dialog" aria-label="Rename items" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h3>Rename {items.length.toLocaleString()} items</h3>
        <div className="br-rules">
          <div className="br-group">
            {field('Find', <input autoFocus value={r.find} onChange={(e) => set('find', e.target.value)} placeholder="Text to change" spellCheck={false} />)}
            {field('Replace with', <input value={r.replace} onChange={(e) => set('replace', e.target.value)} placeholder="Leave empty to remove it" spellCheck={false} />)}
            <div className="br-checks">
              <label>
                <input type="checkbox" checked={r.matchCase} onChange={(e) => set('matchCase', e.target.checked)} /> Match case
              </label>
              <label title="A regular expression: $1 in Replace puts back what's in brackets">
                <input type="checkbox" checked={r.regex} onChange={(e) => set('regex', e.target.checked)} /> Pattern (regex)
              </label>
            </div>
            {reError && <p className="br-error">{reError}</p>}
          </div>
          <div className="br-group">
            {field(
              'Numbers',
              <select value={r.number} onChange={(e) => set('number', e.target.value as NumberMode)}>
                <option value="off">None</option>
                <option value="replace">New name + number</option>
                <option value="prefix">Before the name</option>
                <option value="suffix">After the name</option>
              </select>
            )}
            {r.number === 'replace' && field('New name', <input value={r.base} onChange={(e) => set('base', e.target.value)} placeholder="Trip" spellCheck={false} />)}
            {r.number !== 'off' && (
              <div className="br-row">
                {field('Start at', <input type="number" min={0} value={r.start} onChange={(e) => set('start', Math.max(0, Number(e.target.value) || 0))} />)}
                {field('Digits', <input type="number" min={1} max={6} value={r.digits} onChange={(e) => set('digits', Math.min(6, Math.max(1, Number(e.target.value) || 1)))} />)}
              </div>
            )}
          </div>
          <div className="br-group">
            {field(
              'Case',
              <select value={r.caseMode} onChange={(e) => set('caseMode', e.target.value as CaseMode)}>
                <option value="keep">As it is</option>
                <option value="lower">lower case</option>
                <option value="upper">UPPER CASE</option>
                <option value="title">Title Case</option>
              </select>
            )}
            {field(
              'Date modified',
              <select value={r.date} onChange={(e) => set('date', e.target.value as DateMode)}>
                <option value="off">Don't add</option>
                <option value="prefix">Before the name</option>
                <option value="suffix">After the name</option>
              </select>
            )}
            <div className="br-checks">
              <label>
                <input type="checkbox" checked={r.changeExt} onChange={(e) => set('changeExt', e.target.checked)} /> Change extension
              </label>
              {r.changeExt && <input className="br-ext" value={r.ext} onChange={(e) => set('ext', e.target.value)} placeholder="jpg" spellCheck={false} />}
            </div>
          </div>
        </div>
        <div className="br-preview" role="table" aria-label="Preview">
          {rows.map((x) => (
            <div key={x.e.path} className={`br-line${x.changed ? ' changed' : ''}${x.problem ? ' problem' : ''}`} role="row">
              <span className="br-old" title={x.e.name}>
                {x.e.name}
              </span>
              <ArrowRight size={13} className="br-arrow" />
              <span className="br-new" title={x.name}>
                {x.name || '(empty)'}
              </span>
              {x.problem && (
                <span className="br-why">
                  <TriangleAlert size={12} /> {x.problem}
                </span>
              )}
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <span className="br-summary">{problems.length ? `${problems.length} name${problems.length === 1 ? '' : 's'} to fix` : `${changed.length} of ${rows.length} will change`}</span>
          <span className="modal-actions-gap" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ready} onClick={() => void run()}>
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </div>
      </div>
    </div>
  )
}
