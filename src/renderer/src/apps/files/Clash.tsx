import { useEffect, useState } from 'react'
import { formatSize, type OpResult } from '@shared/fs'
import { mediaUrl } from '@shared/media'
import type { Clash, ClashChoice } from '@shared/vexa'
import { KIND_COLOR, KIND_ICON, kindOf } from './fileTypes'
import { record } from './undo'

/**
 * "This name is taken" (option A): one clash at a time, the incoming item beside the one that's there (a thumbnail,
 * size and date, with "newer" and "bigger" marked), Replace / Skip / Keep both, and "do this for the rest".
 * Every copy and move in Vexa goes through transferFiles, which asks here first and records the undo step.
 */

type Answer = Record<string, ClashChoice> | null
let ask: ((list: Clash[]) => Promise<Answer>) | null = null

const items = (n: number): string => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** Copies or moves (asking about taken names first); undo is recorded unless something was replaced. */
export async function transferFiles(list: string[], dest: string, move: boolean): Promise<OpResult> {
  const clashes = await window.facet.vexa.clashes(list, dest, move)
  let choices: Record<string, ClashChoice> = {}
  if (clashes.length) {
    const answer = ask ? await ask(clashes) : null
    if (!answer) return { ok: false, error: 'Cancelled.' }
    choices = answer
    if (Object.keys(choices).length === list.length && Object.values(choices).every((c) => c === 'skip')) return { ok: true, paths: [], note: 'Nothing to do: every item was skipped.' }
  }
  const res = await window.facet.vexa.transfer(list, dest, move, choices)
  if (res.ok && !Object.values(choices).includes('replace')) {
    if (move) record.moved(res.pairs)
    else record.created(res.pairs?.map((p) => p[1]), `Copy ${items(res.pairs?.length ?? 0)}`)
  }
  return res
}

/** Mount once per window: shows the questions transferFiles asks. */
export function ClashHost() {
  const [q, setQ] = useState<{ list: Clash[]; done(a: Answer): void } | null>(null)
  useEffect(() => {
    ask = (list) => new Promise<Answer>((done) => setQ({ list, done }))
    return () => {
      ask = null
    }
  }, [])
  if (!q) return null
  return (
    <ClashDialog
      list={q.list}
      onDone={(a) => {
        q.done(a)
        setQ(null)
      }}
    />
  )
}

function Side({ title, path, isDir, size, modified, newer, bigger }: { title: string; path: string; isDir: boolean; size: number; modified: number; newer: boolean; bigger: boolean }) {
  const ext = isDir ? '' : (path.split('.').pop() ?? '').toLowerCase()
  const kind = kindOf({ isDir, ext, size })
  const Icon = KIND_ICON[kind]
  const [thumb, setThumb] = useState(kind === 'image' || kind === 'video' || kind === 'pdf')
  return (
    <div className="clash-side">
      <div className="clash-title">{title}</div>
      <div className="clash-thumb">
        {thumb ? <img src={mediaUrl('thumb', path, { s: 192 })} alt="" draggable={false} onError={() => setThumb(false)} /> : <Icon size={40} color={KIND_COLOR[kind]} />}
      </div>
      <div className="clash-meta">
        {!isDir && (
          <span>
            {formatSize(size)}
            {bigger && <em> · bigger</em>}
          </span>
        )}
        <span>
          {dateFmt.format(modified)}
          {newer && <em> · newer</em>}
        </span>
      </div>
    </div>
  )
}

function ClashDialog({ list, onDone }: { list: Clash[]; onDone(a: Answer): void }) {
  const [i, setI] = useState(0)
  const [answers, setAnswers] = useState<Record<string, ClashChoice>>({})
  const [all, setAll] = useState(false)
  const c = list[i]
  const left = list.length - i - 1

  const choose = (choice: ClashChoice): void => {
    const next = { ...answers }
    // "Do this for the rest": Replace falls back to Keep both where a file meets a folder.
    const rest = all ? list.slice(i) : [c]
    for (const x of rest) next[x.src] = choice === 'replace' && x.mismatch ? 'keep' : choice
    if (all || i + 1 >= list.length) return onDone(next)
    setAnswers(next)
    setI(i + 1)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onDone(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onDone])

  const folder = c.isDir && !c.mismatch
  return (
    <div className="modal-backdrop" onClick={() => onDone(null)}>
      <div className="modal clash-modal" role="alertdialog" aria-label="Name already taken" onClick={(e) => e.stopPropagation()}>
        <h3>
          “{c.name}” is already {c.mismatch ? 'taken' : 'there'}
          {list.length > 1 && <span className="clash-count"> · {i + 1} of {list.length}</span>}
        </h3>
        <div className="clash-sides">
          <Side title="Coming in" path={c.src} isDir={c.isDir} size={c.srcSize} modified={c.srcModified} newer={c.srcModified > c.destModified + 1000} bigger={!c.isDir && c.srcSize > c.destSize} />
          <Side title="Already there" path={c.dest} isDir={c.isDir !== c.mismatch} size={c.destSize} modified={c.destModified} newer={c.destModified > c.srcModified + 1000} bigger={!c.isDir && c.destSize > c.srcSize} />
        </div>
        {c.mismatch && <p className="setting-hint">One is a folder and the other a file, so it can't be replaced.</p>}
        {folder && <p className="setting-hint">Merge puts what's inside together; files with the same name are replaced.</p>}
        {left > 0 && (
          <label className="clash-all">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Do this for the other {items(left)}
          </label>
        )}
        <div className="modal-actions">
          <button className="btn" onClick={() => onDone(null)}>
            Cancel
          </button>
          <span className="modal-actions-gap" />
          <button className="btn" onClick={() => choose('skip')}>
            Skip
          </button>
          <button className="btn" onClick={() => choose('keep')} title={`Keeps both: the new one gets a name like “${c.name.replace(/(\.[^.]*)?$/, ' (2)$1')}”`}>
            Keep both
          </button>
          {!c.mismatch && (
            <button className="btn primary" autoFocus onClick={() => choose('replace')}>
              {folder ? 'Merge' : 'Replace'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
