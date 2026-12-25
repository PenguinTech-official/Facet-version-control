import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, FilePlus, FolderOpen, FolderPlus, Pencil, RotateCw, SquareTerminal, Trash2, type LucideIcon } from 'lucide-react'
import type { FileEntry } from '@shared/fs'
import { KIND_COLOR, KIND_ICON, kindOf } from '../../components/fileTypes'
import { baseName, openFile } from './documents'
import { ask } from './dialog'
import { useEditor } from './editorStore'
import { useGit } from './gitStore'

/** Children of each loaded folder. Shared so the tree survives being hidden. */
const cache = new Map<string, FileEntry[]>()
const listeners = new Set<() => void>()
const changed = (): void => listeners.forEach((l) => l())

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const sortEntries = (list: FileEntry[]): FileEntry[] => [...list].sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : collator.compare(a.name, b.name)))
const parentOf = (p: string): string => p.replace(/[\\/][^\\/]+[\\/]?$/, '')
const join = (dir: string, name: string): string => (/[\\/]$/.test(dir) ? dir + name : `${dir}\\${name}`)

async function load(dir: string): Promise<void> {
  const r = await window.facet.fs.list(dir)
  cache.set(dir, sortEntries(r.entries))
  changed()
}

/** Reloads the folders that contain changed paths (only those already shown). */
export function refreshTree(paths: string[]): void {
  const dirs = new Set(paths.map(parentOf))
  for (const d of dirs) if (cache.has(d)) load(d)
}

export function resetTree(): void {
  cache.clear()
  changed()
}

interface Menu {
  x: number
  y: number
  entry: FileEntry | null
  /** Folder new items go into. */
  dir: string
}

type Creating = { dir: string; kind: 'file' | 'folder' } | null

export function FileTree({ onTerminal, notify }: { onTerminal(cwd: string): void; notify(text: string, error?: boolean): void }) {
  const root = useEditor((s) => s.root)
  const expanded = useEditor((s) => s.expanded)
  const activePath = useEditor((s) => s.tabs.find((t) => t.id === s.activeId)?.path ?? null)
  const marks = useGit((s) => s.marks)
  const changedFolders = useGit((s) => s.folders)
  const [, force] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [creating, setCreating] = useState<Creating>(null)
  const [menu, setMenu] = useState<Menu | null>(null)

  useEffect(() => {
    const l = (): void => force((n) => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])

  // Load expanded folders that aren't loaded yet.
  useEffect(() => {
    for (const d of expanded) if (!cache.has(d)) load(d)
  }, [expanded])

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  const run = useCallback(
    async (p: Promise<{ ok: boolean; error?: string; paths?: string[] }>, dir: string): Promise<string | null> => {
      const r = (await p) as { ok: true; paths?: string[] } | { ok: false; error: string }
      if (!r.ok) {
        notify(r.error, true)
        return null
      }
      await load(dir)
      return r.paths?.[0] ?? null
    },
    [notify]
  )

  if (!root) return null

  const create = async (name: string): Promise<void> => {
    const c = creating
    setCreating(null)
    if (!c || !name.trim()) return
    const made = await run(c.kind === 'file' ? window.facet.fs.newFile(c.dir, name.trim()) : window.facet.fs.mkdir(c.dir, name.trim()), c.dir)
    if (made) {
      setSelected(made)
      if (c.kind === 'file') openFile(made)
      else useEditor.getState().toggleExpanded(made, true)
    }
  }

  const rename = async (e: FileEntry, name: string): Promise<void> => {
    setRenaming(null)
    if (!name.trim() || name === e.name) return
    const made = await run(window.facet.fs.rename(e.path, name.trim()), parentOf(e.path))
    if (made) setSelected(made)
  }

  const remove = async (e: FileEntry): Promise<void> => {
    const tab = useEditor.getState().tabs.find((t) => t.path?.toLowerCase() === e.path.toLowerCase())
    const choice = await ask(`Move “${e.name}” to the Recycle Bin?`, [{ label: 'Move to Recycle Bin', kind: 'danger' }, { label: 'Cancel' }], tab?.dirty ? 'It has unsaved changes in Devora.' : 'You can restore it from the Recycle Bin.')
    if (choice !== 0) return
    await run(window.facet.fs.trash([e.path]), parentOf(e.path))
  }

  const startCreate = (dir: string, kind: 'file' | 'folder'): void => {
    useEditor.getState().toggleExpanded(dir, true)
    setCreating({ dir, kind })
  }

  const rows: React.ReactNode[] = []
  const walk = (dir: string, depth: number): void => {
    if (creating?.dir === dir) {
      rows.push(<NameInput key={`new:${dir}`} depth={depth} isDir={creating.kind === 'folder'} initial="" onDone={create} />)
    }
    for (const e of cache.get(dir) ?? []) {
      const open = e.isDir && expanded.has(e.path)
      if (renaming === e.path) rows.push(<NameInput key={e.path} depth={depth} isDir={e.isDir} initial={e.name} onDone={(n) => rename(e, n)} />)
      else
        rows.push(
          <Row
            key={e.path}
            entry={e}
            depth={depth}
            open={open}
            git={e.isDir ? (changedFolders.has(e.path.toLowerCase()) ? 'dir' : '') : (marks.get(e.path.toLowerCase()) ?? '')}
            selected={selected === e.path}
            active={!!activePath && activePath.toLowerCase() === e.path.toLowerCase()}
            onClick={() => {
              setSelected(e.path)
              if (e.isDir) useEditor.getState().toggleExpanded(e.path)
              else openFile(e.path)
            }}
            onContext={(ev) => {
              ev.preventDefault()
              setSelected(e.path)
              setMenu({ x: ev.clientX, y: ev.clientY, entry: e, dir: e.isDir ? e.path : parentOf(e.path) })
            }}
            onKey={(ev) => {
              if (ev.key === 'F2') setRenaming(e.path)
              else if (ev.key === 'Delete') remove(e)
              else return
              ev.preventDefault()
            }}
          />
        )
      if (open) walk(e.path, depth + 1)
    }
  }
  walk(root, 0)

  const m = menu
  type Item = [string, LucideIcon, () => void] | null
  const items: Item[] = m
    ? [
        ['New file', FilePlus, () => startCreate(m.dir, 'file')],
        ['New folder', FolderPlus, () => startCreate(m.dir, 'folder')],
        null,
        ...(m.entry
          ? ([
              ['Rename', Pencil, () => setRenaming(m.entry!.path)],
              ['Move to Recycle Bin', Trash2, () => remove(m.entry!)],
              null,
              ['Copy path', Copy, () => window.facet.fs.copyPath([m.entry!.path])]
            ] as Item[])
          : []),
        ['Open in terminal', SquareTerminal, () => onTerminal(m.dir)],
        ['Show in Explorer', FolderOpen, () => (m.entry ? window.facet.fs.showInFolder(m.entry.path) : void window.facet.fs.open(m.dir))],
        ['Refresh', RotateCw, () => load(m.dir)]
      ]
    : []

  return (
    <div
      className="tree"
      role="tree"
      onContextMenu={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, entry: null, dir: root })
      }}
    >
      <div className="tree-head">
        <span className="tree-root" title={root}>
          {baseName(root) || root}
        </span>
        <button className="icon-btn small" title="New file" aria-label="New file" onClick={() => startCreate(selectedDir(selected, root), 'file')}>
          <FilePlus size={14} />
        </button>
        <button className="icon-btn small" title="New folder" aria-label="New folder" onClick={() => startCreate(selectedDir(selected, root), 'folder')}>
          <FolderPlus size={14} />
        </button>
        <button className="icon-btn small" title="Refresh" aria-label="Refresh" onClick={() => [...expanded].forEach(load)}>
          <RotateCw size={13} />
        </button>
      </div>
      {rows}
      {m && (
        <div className="context-menu" style={{ left: Math.min(m.x, window.innerWidth - 230), top: Math.min(m.y, window.innerHeight - 300) }} onMouseDown={(e) => e.stopPropagation()} role="menu">
          {items.map((it, i) =>
            it === null ? (
              <div key={i} className="menu-sep" />
            ) : (
              <button
                key={it[0]}
                className={`menu-item${it[1] === Trash2 ? ' danger' : ''}`}
                role="menuitem"
                onClick={() => {
                  setMenu(null)
                  it[2]()
                }}
              >
                {(() => {
                  const I = it[1]
                  return <I size={15} />
                })()}
                <span>{it[0]}</span>
              </button>
            )
          )}
        </div>
      )}
    </div>
  )
}

/** New items go into the selected folder, or next to the selected file. */
function selectedDir(selected: string | null, root: string): string {
  if (!selected) return root
  for (const [dir, list] of cache) {
    const e = list.find((x) => x.path === selected)
    if (e) return e.isDir ? e.path : dir
  }
  return root
}

function Row(props: { git: string; entry: FileEntry; depth: number; open: boolean; selected: boolean; active: boolean; onClick(): void; onContext(e: React.MouseEvent): void; onKey(e: React.KeyboardEvent): void }) {
  const { entry: e } = props
  const kind = kindOf(e)
  const Icon = KIND_ICON[kind]
  return (
    <button
      className={`tree-row${props.selected ? ' selected' : ''}${props.active ? ' active' : ''}${e.hidden ? ' hidden-file' : ''}`}
      style={{ paddingLeft: 8 + props.depth * 14 }}
      role="treeitem"
      aria-expanded={e.isDir ? props.open : undefined}
      title={e.path}
      onClick={props.onClick}
      onContextMenu={props.onContext}
      onKeyDown={props.onKey}
      draggable
      onDragStart={(ev) => {
        ev.preventDefault()
        window.facet.fs.startDrag([e.path])
      }}
    >
      <span className="tree-twisty">{e.isDir ? props.open ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}</span>
      <Icon size={15} color={KIND_COLOR[kind]} className="tree-icon" />
      <span className={`tree-name${props.git ? ` m-${props.git}` : ''}`}>{e.name}</span>
      {props.git === 'dir' ? <span className="tree-dot" /> : props.git ? <span className={`git-letter m-${props.git}`}>{props.git}</span> : null}
    </button>
  )
}

function NameInput({ depth, isDir, initial, onDone }: { depth: number; isDir: boolean; initial: string; onDone(name: string): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current!
    el.focus()
    const dot = isDir ? -1 : initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial, isDir])
  const finish = (v: string): void => {
    if (done.current) return
    done.current = true
    onDone(v)
  }
  return (
    <div className="tree-row editing" style={{ paddingLeft: 8 + depth * 14 + 14 }}>
      <input
        ref={ref}
        className="rename-box"
        defaultValue={initial}
        spellCheck={false}
        aria-label={initial ? 'New name' : isDir ? 'Folder name' : 'File name'}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') finish(e.currentTarget.value)
          if (e.key === 'Escape') finish(initial)
        }}
        onBlur={(e) => finish(e.currentTarget.value)}
      />
    </div>
  )
}

export { join as joinPath }
