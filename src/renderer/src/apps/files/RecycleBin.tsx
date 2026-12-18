import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, RotateCcw, RotateCw, Trash2, Undo2 } from 'lucide-react'
import { formatSize } from '@shared/fs'
import type { RecycledItem } from '@shared/vexa'
import { Menu, type MenuEntry } from '../../components/Menu'
import { KIND_COLOR, KIND_ICON, kindOf } from './fileTypes'

/**
 * The Recycle Bin inside Vexa: what you deleted, where from and when (newest first), with Restore, Delete
 * permanently and Empty. It reads Windows' own Recycle Bin, so Explorer shows the same items.
 */

/** Sent on the window when items went into or out of the Recycle Bin elsewhere in Vexa. */
export const RECYCLE_CHANGED = 'facet-recycle-changed'
export const recycleChanged = (): void => void window.dispatchEvent(new Event(RECYCLE_CHANGED))

type SortKey = 'name' | 'original' | 'deleted' | 'size'
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '') || p
const items = (n: number): string => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

/** While a dialog is open: Escape closes it, wherever focus is. */
export function EscapeCloses({ onClose }: { onClose(): void }): null {
  // One listener for the dialog's whole life: one re-added mid-keypress (a re-render) would miss that key.
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return null
}

export function RecycleBinPage({ filter, say, onOpenFolder }: { filter: string; say(m: string, error?: boolean): void; onOpenFolder(p: string): void }) {
  const [list, setList] = useState<RecycledItem[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'deleted', desc: true })
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [confirm, setConfirm] = useState<{ ids: string[]; all: boolean } | null>(null)

  const load = useCallback(async () => {
    const l = await window.facet.vexa.recycleList()
    setList(l)
    setSelected((s) => new Set([...s].filter((id) => l.some((x) => x.id === id))))
  }, [])
  useEffect(() => {
    void load()
    const again = (): void => void load()
    window.addEventListener(RECYCLE_CHANGED, again)
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener(RECYCLE_CHANGED, again)
      window.removeEventListener('focus', again)
    }
  }, [load])

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const l = (list ?? []).filter((x) => !q || x.name.toLowerCase().includes(q) || x.original.toLowerCase().includes(q))
    const k = sort.key
    l.sort((a, b) => {
      const v = k === 'deleted' ? a.deleted - b.deleted : k === 'size' ? a.size - b.size : (k === 'name' ? a.name : a.original).localeCompare(k === 'name' ? b.name : b.original, undefined, { numeric: true, sensitivity: 'base' })
      return sort.desc ? -v : v
    })
    return l
  }, [list, filter, sort])

  const chosen = shown.filter((x) => selected.has(x.id))
  const total = (list ?? []).reduce((n, x) => n + x.size, 0)

  const restore = async (ids: string[]): Promise<void> => {
    if (!ids.length) return
    const r = await window.facet.vexa.recycleRestore(ids)
    if (!r.ok) say(r.error, true)
    else say(r.note ?? `Restored ${items(r.paths?.length ?? ids.length)}`, !!r.note)
    void load()
  }
  const remove = async (ids: string[]): Promise<void> => {
    setConfirm(null)
    const r = await window.facet.vexa.recycleRemove(ids)
    if (!r.ok) say(r.error, true)
    else say(`Deleted ${items(ids.length)}`)
    void load()
  }

  const click = (e: React.MouseEvent, x: RecycledItem): void => {
    if (e.shiftKey && anchor) {
      const a = shown.findIndex((y) => y.id === anchor)
      const b = shown.findIndex((y) => y.id === x.id)
      const range = shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((y) => y.id)
      setSelected(new Set(e.ctrlKey ? [...selected, ...range] : range))
      return
    }
    setAnchor(x.id)
    if (e.ctrlKey) {
      const next = new Set(selected)
      if (next.has(x.id)) next.delete(x.id)
      else next.add(x.id)
      setSelected(next)
    } else if (!(e.button === 2 && selected.has(x.id))) setSelected(new Set([x.id]))
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'a' && e.ctrlKey) setSelected(new Set(shown.map((x) => x.id)))
    else if (e.key === 'Enter' && chosen.length) void restore(chosen.map((x) => x.id))
    else if (e.key === 'Delete' && chosen.length) setConfirm({ ids: chosen.map((x) => x.id), all: false })
    else if (e.key === 'F5') void load()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const header = (key: SortKey, label: string, cls: string) => (
    <button className={`col ${cls}`} onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key === 'deleted' || key === 'size' }))}>
      {label}
      {sort.key === key && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
    </button>
  )

  const menuEntries: MenuEntry[] = chosen.length
    ? [
        { label: 'Restore', icon: Undo2, keys: 'Enter', run: () => void restore(chosen.map((x) => x.id)) },
        ...(chosen.length === 1 ? [{ label: 'Open the folder it was in', icon: RotateCcw, run: () => onOpenFolder(dirOf(chosen[0].original)) }] : []),
        null,
        { label: 'Delete permanently', icon: Trash2, keys: 'Del', danger: true, run: () => setConfirm({ ids: chosen.map((x) => x.id), all: false }) }
      ]
    : [
        { label: 'Refresh', icon: RotateCw, keys: 'F5', run: () => void load() },
        ...(list?.length ? [null, { label: 'Empty Recycle Bin', icon: Trash2, danger: true, run: () => setConfirm({ ids: list.map((x) => x.id), all: true }) }] : [])
      ]

  return (
    <div className="recycle" tabIndex={0} onKeyDown={onKey}>
      <div className="recycle-bar">
        <span className="recycle-summary">{list === null ? 'Reading the Recycle Bin…' : list.length ? `${items(list.length)} · ${formatSize(total)}` : 'The Recycle Bin is empty'}</span>
        <span className="modal-actions-gap" />
        <button className="btn" disabled={!chosen.length} onClick={() => void restore(chosen.map((x) => x.id))}>
          <Undo2 size={14} /> Restore{chosen.length > 1 ? ` ${chosen.length}` : ''}
        </button>
        <button className="btn" disabled={!chosen.length} onClick={() => setConfirm({ ids: chosen.map((x) => x.id), all: false })}>
          <Trash2 size={14} /> Delete
        </button>
        <button className="btn danger" disabled={!list?.length} onClick={() => list && setConfirm({ ids: list.map((x) => x.id), all: true })}>
          Empty Recycle Bin
        </button>
        <button className="tool-btn" onClick={() => void load()} aria-label="Refresh (F5)" title="Refresh (F5)">
          <RotateCw size={15} />
        </button>
      </div>
      <div className="recycle-head">
        {header('name', 'Name', 'col-name')}
        {header('original', 'Original location', 'col-orig')}
        {header('deleted', 'Date deleted', 'col-date')}
        {header('size', 'Size', 'col-size')}
      </div>
      <div
        className="recycle-list"
        onMouseDown={(e) => e.target === e.currentTarget && setSelected(new Set())}
        onContextMenu={(e) => {
          e.preventDefault()
          if (e.target === e.currentTarget) setSelected(new Set())
          setMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        {shown.map((x) => {
          const ext = x.isDir ? '' : (x.name.split('.').pop() ?? '').toLowerCase()
          const kind = kindOf({ isDir: x.isDir, ext, size: x.size })
          const Icon = KIND_ICON[kind]
          return (
            <div key={x.id} className={`list-row${selected.has(x.id) ? ' selected' : ''}`} role="row" aria-selected={selected.has(x.id)} onMouseDown={(e) => click(e, x)} onDoubleClick={() => void restore([x.id])} title="Double-click to restore">
              <span className="col col-name">
                <Icon size={16} color={KIND_COLOR[kind]} className="item-icon" />
                <span className="item-name">{x.name}</span>
              </span>
              <span className="col col-orig" title={x.original}>
                {dirOf(x.original)}
              </span>
              <span className="col col-date">{dateFmt.format(x.deleted)}</span>
              <span className="col col-size">{formatSize(x.size)}</span>
            </div>
          )
        })}
      </div>
      {menu && <Menu x={menu.x} y={menu.y} label="Recycle Bin" entries={menuEntries} onClose={() => setMenu(null)} />}
      {confirm && (
        <div className="modal-backdrop" onClick={() => setConfirm(null)}>
            <EscapeCloses onClose={() => setConfirm(null)} />
          <div className="modal" role="alertdialog" aria-label="Delete permanently" onClick={(e) => e.stopPropagation()}>
            <h3>{confirm.all ? `Empty the Recycle Bin (${items(confirm.ids.length)})?` : `Permanently delete ${items(confirm.ids.length)}?`}</h3>
            <p className="setting-hint">They can't be restored afterwards.</p>
            <div className="modal-actions">
              <button className="btn" autoFocus onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void remove(confirm.ids)}>
                {confirm.all ? 'Empty Recycle Bin' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
