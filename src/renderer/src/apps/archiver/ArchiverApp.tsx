import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileArchive,
  FilePlus,
  Folder,
  FolderDown,
  FolderOpen,
  FolderPlus,
  Lock,
  PackageOpen,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react'
import { ARCHIVE_EXTS, isArchiveName, type ArchiveProgress, type CreateOptions } from '@shared/archive'
import { formatSize, type FileEntry, type FileStat, type OpResult } from '@shared/fs'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { KIND_COLOR, KIND_ICON, kindOf, typeLabel } from '../../components/fileTypes'
import { Menu, type MenuEntry } from '../../components/Menu'
import { TextFieldMenus } from '../../components/TextMenu'
import { TitleBar } from '../../components/TitleBar'
import { useStore } from '../../store'
import { CompressDialog, PasswordDialog } from './ArchiveDialogs'

/**
 * Zyvera, the archive manager (layout A): the archive's folders on the left, a table of what's in the open folder,
 * a toolbar for the archive and a status bar with its totals. Drop an archive to open it, files onto the table (or
 * onto a folder) to add them, files onto the start screen to pack them; drag items out to extract them where you
 * drop them (Explorer, the desktop, mail, chat apps).
 */

type SortKey = 'name' | 'size' | 'type' | 'modified'

const SEP = '\\'
/** The table's row and heading heights (.zy-row, .zy-head), and the rows drawn beyond what's in view. */
const ROW = 30
const HEAD = 32
const EXTRA = 12
const nameOf = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
const parentOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '')
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function statToEntry(s: FileStat): FileEntry {
  return { name: s.name, path: s.path, isDir: s.isDir, size: s.isDir ? 0 : s.size, modified: s.modified, created: s.created, ext: s.isDir ? '' : (s.name.split('.').pop() ?? '').toLowerCase(), hidden: false, isLink: false }
}

/** Everything in the archive, for the status bar (stops after 20,000 items: big archives show "at least"). */
async function measure(root: string): Promise<{ files: number; folders: number; size: number; more: boolean }> {
  const out = { files: 0, folders: 0, size: 0, more: false }
  const queue = [root]
  while (queue.length) {
    const r = await window.facet.fs.list(queue.shift()!, true)
    for (const e of r.entries) {
      if (out.files + out.folders > 20_000) {
        out.more = true
        return out
      }
      if (e.isDir) {
        out.folders++
        queue.push(e.path)
      } else {
        out.files++
        out.size += e.size
      }
    }
  }
  return out
}

/** One folder in the tree; children are listed when it's opened. */
function TreeNode({ path, name, depth, current, open, onToggle, onGo, onDragLabel, onDropFiles, version }: { path: string; name: string; depth: number; current: string; open: Set<string>; onToggle(p: string): void; onGo(p: string): void; onDragLabel(e: React.DragEvent, label: string): void; onDropFiles(e: React.DragEvent, dest: string): void; version: number }) {
  const [kids, setKids] = useState<FileEntry[] | null>(null)
  const isOpen = open.has(path.toLowerCase())
  useEffect(() => {
    if (!isOpen) return
    let live = true
    void window.facet.fs.list(path).then((r) => live && setKids(r.entries.filter((e) => e.isDir).sort((a, b) => collator.compare(a.name, b.name))))
    return () => {
      live = false
    }
  }, [isOpen, path, version])
  const active = current.toLowerCase() === path.toLowerCase()
  return (
    <>
      <div
        className={`zy-tree-row${active ? ' active' : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        onClick={() => onGo(path)}
        onDragOver={(e) => {
          onDragLabel(e, name)
          if (e.defaultPrevented) e.currentTarget.classList.add('drop')
        }}
        onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
        onDrop={(e) => {
          e.currentTarget.classList.remove('drop')
          onDropFiles(e, path)
        }}
        title={name}
      >
        <button
          className="zy-tree-twisty"
          aria-label={isOpen ? 'Collapse' : 'Expand'}
          onClick={(e) => {
            e.stopPropagation()
            onToggle(path)
          }}
        >
          {kids && kids.length === 0 && isOpen ? null : isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {depth === 0 ? <FileArchive size={14} color={KIND_COLOR.archive} /> : <Folder size={14} color={KIND_COLOR.folder} />}
        <span className="zy-tree-name">{name}</span>
      </div>
      {isOpen && kids?.map((k) => <TreeNode key={k.path} path={k.path} name={k.name} depth={depth + 1} current={current} open={open} onToggle={onToggle} onGo={onGo} onDragLabel={onDragLabel} onDropFiles={onDropFiles} version={version} />)}
    </>
  )
}

export default function ArchiverApp() {
  const launchFiles = useStore((s) => s.launch.files)
  const [archive, setArchive] = useState<string | null>(launchFiles[0] ?? null)
  const [dir, setDir] = useState<string | null>(launchFiles[0] ?? null)
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [editable, setEditable] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'name', asc: true })
  const [treeOpen, setTreeOpen] = useState<Set<string>>(new Set())
  const [version, setVersion] = useState(0)
  const [totals, setTotals] = useState<{ files: number; folders: number; size: number; more: boolean; archiveSize: number } | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean; folder?: string } | null>(null)
  const [progress, setProgress] = useState<ArchiveProgress | null>(null)
  const [pwAsk, setPwAsk] = useState<{ archive: string; error?: string; busy?: boolean; answer(ok: boolean): void } | null>(null)
  const [compressItems, setCompressItems] = useState<FileEntry[] | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string[] | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null)
  const [dropHint, setDropHint] = useState<string | null>(null)
  const busy = useRef(0)
  const dirRef = useRef(dir)
  dirRef.current = dir
  /** Items this window is dragging out: dropping them back on it does nothing. */
  const draggingOut = useRef(false)

  const say = (text: string, isError = false, folder?: string): void => setNotice({ text, error: isError, folder })
  useEffect(() => {
    if (!notice || notice.folder) return
    const t = setTimeout(() => setNotice(null), 4500)
    return () => clearTimeout(t)
  }, [notice])
  useEffect(() => window.facet.archive.onProgress((p) => busy.current > 0 && setProgress(p)), [])

  const askPassword = useCallback(
    (a: string): Promise<boolean> =>
      new Promise((resolve) =>
        setPwAsk({
          archive: a,
          answer: (ok) => {
            setPwAsk(null)
            resolve(ok)
          }
        })
      ),
    []
  )

  const load = useCallback(
    async (d: string): Promise<void> => {
      setLoading(true)
      const r = await window.facet.fs.list(d, true)
      if (dirRef.current !== d) return
      setLoading(false)
      setEntries(r.entries)
      setError(r.error ?? '')
      setEditable(!!r.editable)
      if (r.needsPassword && r.archive && (await askPassword(r.archive)) && dirRef.current === d) return load(d)
    },
    [askPassword]
  )

  // The archive: title, recent list, totals; and its folders as you go.
  useEffect(() => {
    if (!archive) {
      document.title = APPS.archiver.name
      return
    }
    document.title = `${nameOf(archive)} - ${APPS.archiver.name}`
    window.facet.recent.add(archive)
    setTreeOpen(new Set([archive.toLowerCase()]))
    setTotals(null)
    let live = true
    void Promise.all([measure(archive), window.facet.fs.stat(archive)]).then(([m, st]) => live && setTotals({ ...m, archiveSize: st?.size ?? 0 }))
    return () => {
      live = false
    }
  }, [archive, version])
  useEffect(() => {
    if (!dir) return
    setSelected(new Set())
    setAnchor(null)
    void load(dir)
  }, [dir, load])

  const openArchive = useCallback((p: string): void => {
    setArchive(p)
    setDir(p)
    setNotice(null)
  }, [])
  useEffect(() => window.facet.onOpenFiles((files) => files[0] && openArchive(files[0])), [openArchive])

  /** Runs an archive job with progress; asks for the password and tries again when one is needed. */
  const job = async (label: string, start: () => Promise<OpResult>): Promise<string[] | null> => {
    busy.current++
    setProgress({ label, percent: -1 })
    try {
      let r = await start()
      while (!r.ok && r.needsPassword) {
        setProgress(null)
        if (!(await askPassword(r.needsPassword))) return null
        setProgress({ label, percent: -1 })
        r = await start()
      }
      if (!r.ok) {
        say(r.error, r.error !== 'Cancelled.')
        return null
      }
      return r.paths ?? []
    } finally {
      if (--busy.current === 0) setProgress(null)
    }
  }
  const refresh = (): void => {
    if (dir) void load(dir)
    setVersion((v) => v + 1)
  }

  // ---------- the table ----------

  const shown = useMemo(() => {
    const dirFirst = (a: FileEntry, b: FileEntry): number => (a.isDir === b.isDir ? 0 : a.isDir ? -1 : 1)
    const by: Record<SortKey, (a: FileEntry, b: FileEntry) => number> = {
      name: (a, b) => collator.compare(a.name, b.name),
      size: (a, b) => a.size - b.size,
      type: (a, b) => collator.compare(typeLabel(a), typeLabel(b)),
      modified: (a, b) => a.modified - b.modified
    }
    return [...entries].sort((a, b) => dirFirst(a, b) || by[sort.key](a, b) * (sort.asc ? 1 : -1) || collator.compare(a.name, b.name))
  }, [entries, sort])
  const selectedEntries = useMemo(() => shown.filter((e) => selected.has(e.path)), [shown, selected])

  // Only the rows in view are drawn: a folder of 20,000 files would take many seconds otherwise.
  const tableRef = useRef<HTMLElement>(null)
  const [view, setView] = useState({ first: 0, count: 60 })
  const measureView = useCallback((): void => {
    const t = tableRef.current
    if (!t) return
    const first = Math.max(0, Math.floor(t.scrollTop / ROW) - EXTRA)
    const count = Math.ceil(t.clientHeight / ROW) + 2 * EXTRA
    setView((v) => (v.first === first && v.count === count ? v : { first, count }))
  }, [])
  useEffect(() => {
    const t = tableRef.current
    if (!t) return
    const seen = new ResizeObserver(measureView)
    seen.observe(t)
    return () => seen.disconnect()
  }, [archive, measureView])
  useEffect(() => {
    tableRef.current?.scrollTo({ top: 0 })
  }, [dir])
  useEffect(measureView, [shown, measureView])
  // The item being named (a new folder can land far down the list) is brought into view.
  useEffect(() => {
    const t = tableRef.current
    const at = renaming ? shown.findIndex((e) => e.path === renaming) : -1
    if (!t || at < 0) return
    const top = at * ROW
    if (top < t.scrollTop) t.scrollTop = top
    else if (top + ROW + HEAD > t.scrollTop + t.clientHeight) t.scrollTop = top + ROW + HEAD - t.clientHeight
  }, [renaming, shown])
  const selectedSize = selectedEntries.reduce((n, e) => n + e.size, 0)

  const click = (e: FileEntry, ev: React.MouseEvent): void => {
    if (ev.shiftKey && anchor) {
      const a = shown.findIndex((x) => x.path === anchor)
      const b = shown.findIndex((x) => x.path === e.path)
      const [lo, hi] = a < b ? [a, b] : [b, a]
      setSelected(new Set(shown.slice(lo, hi + 1).map((x) => x.path)))
      return
    }
    if (ev.ctrlKey) {
      const next = new Set(selected)
      if (next.has(e.path)) next.delete(e.path)
      else next.add(e.path)
      setSelected(next)
    } else if (!selected.has(e.path) || ev.button === 0) setSelected(new Set([e.path]))
    setAnchor(e.path)
  }

  const open = async (e: FileEntry): Promise<void> => {
    if (e.isDir) return setDir(e.path)
    const made = await job('Opening', () => window.facet.archive.open(e.path))
    if (made?.[0]) {
      const err = await window.facet.fs.open(made[0])
      if (err) say(err, true)
    }
  }
  const up = (): void => {
    if (dir && archive && dir.toLowerCase() !== archive.toLowerCase()) setDir(parentOf(dir))
  }

  // ---------- actions ----------

  const extractTo = async (items: string[] | null, dest?: string): Promise<void> => {
    if (!archive) return
    const target = dest ?? (await window.facet.fs.pick({ folders: true }))[0]
    if (!target) return
    const made = items ? await job('Extracting', () => window.facet.archive.extract(items, target)) : await job('Extracting', () => window.facet.archive.extractAll(archive, target))
    if (made) say(`Extracted ${items ? (items.length === 1 ? `“${nameOf(items[0])}”` : `${items.length} items`) : 'everything'} to ${nameOf(target)}`, false, items ? target : (made[0] ?? target))
  }
  const extractAll = async (): Promise<void> => {
    if (!archive) return
    const made = await job('Extracting', () => window.facet.archive.extractAll(archive))
    if (made?.[0]) say(`Extracted to ${nameOf(made[0])}`, false, made[0])
  }
  const add = async (paths: string[], dest = dir): Promise<void> => {
    if (!dest || !paths.length) return
    // Dropped while the archive was still loading: look before saying it can't be changed.
    if (!editable && !(await window.facet.fs.list(dest)).editable) return say(`${APPS.archiver.name} can change ZIP, 7z, TAR and WIM archives. Extract this one, or pack the files into a new archive.`, true)
    const made = await job('Adding', () => window.facet.archive.add(paths, dest))
    if (made) {
      say(`Added ${paths.length === 1 ? `“${nameOf(paths[0])}”` : `${paths.length} items`}${dest === dir ? '' : ` to ${nameOf(dest)}`}`)
      refresh()
    }
  }
  const pickAndAdd = async (folders: boolean): Promise<void> => add(await window.facet.fs.pick({ folders, multi: true }))
  const newFolder = async (): Promise<void> => {
    if (!dir || !editable) return
    const made = await job('Creating folder', () => window.facet.archive.mkdir(dir, 'New folder'))
    if (made?.[0]) {
      await load(dir)
      setVersion((v) => v + 1)
      setSelected(new Set([made[0]]))
      setRenaming(made[0])
    }
  }
  const rename = async (e: FileEntry, name: string): Promise<void> => {
    setRenaming(null)
    if (!name || name === e.name) return
    if (await job('Renaming', () => window.facet.archive.rename(e.path, name))) refresh()
  }
  const remove = async (items: string[]): Promise<void> => {
    setConfirmRemove(null)
    if (await job('Deleting', () => window.facet.archive.remove(items))) {
      say(items.length === 1 ? `Deleted “${nameOf(items[0])}”` : `Deleted ${items.length} items`)
      refresh()
    }
  }
  const test = async (): Promise<void> => {
    if (archive && (await job('Testing', () => window.facet.archive.test(archive)))) say('No errors found: every file checks out.')
  }
  const pack = async (folders: boolean): Promise<void> => {
    const picked = await window.facet.fs.pick({ folders, multi: true })
    const stats = (await Promise.all(picked.map((p) => window.facet.fs.stat(p)))).filter((s): s is FileStat => !!s)
    if (stats.length) setCompressItems(stats.map(statToEntry))
  }
  const createArchive = async (opts: CreateOptions): Promise<void> => {
    const list = compressItems
    setCompressItems(null)
    if (!list) return
    const made = await job('Compressing', () => window.facet.archive.create(list.map((e) => e.path), opts))
    if (made?.[0]) openArchive(made[0])
  }

  // ---------- drag and drop ----------

  const droppedPaths = (e: React.DragEvent): string[] => [...e.dataTransfer.files].map((f) => window.facet.fs.pathForFile(f)).filter(Boolean)
  /** Files dropped from outside: onto a folder (or the open one) they're added; an archive on its own is opened. */
  const dropFiles = (e: React.DragEvent, dest: string | null): void => {
    e.preventDefault()
    e.stopPropagation()
    setDropHint(null)
    if (draggingOut.current) return
    const paths = droppedPaths(e)
    if (!paths.length) return
    if (!archive || (!editable && paths.length === 1 && isArchiveName(paths[0]))) {
      if (paths.length === 1 && isArchiveName(paths[0])) return openArchive(paths[0])
      void Promise.all(paths.map((p) => window.facet.fs.stat(p))).then((s) => setCompressItems(s.filter((x): x is FileStat => !!x).map(statToEntry)))
      return
    }
    void add(paths, dest ?? dir)
  }
  const dragOver = (e: React.DragEvent, label: string): void => {
    if (!e.dataTransfer.types.includes('Files') || draggingOut.current) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    const text = !archive ? 'Drop an archive to open it, or files to pack them' : editable ? `Add to ${label}` : 'Read-only archive: drop an archive to open it instead'
    if (dropHint !== text) setDropHint(text)
  }
  /** Dragging items out: they're extracted to a temporary folder first, then handed to Windows' drag. */
  const dragOut = async (e: React.DragEvent, row: FileEntry): Promise<void> => {
    e.preventDefault()
    const items = selected.has(row.path) ? selectedEntries : [row]
    draggingOut.current = true
    // Big items take a moment to extract: let go before they're ready, and Windows would drop them on the spot.
    let released = false
    const onUp = (): void => {
      released = true
    }
    window.addEventListener('mouseup', onUp, true)
    try {
      const files: string[] = []
      for (const it of items) {
        const made = await job('Preparing', () => window.facet.archive.open(it.path))
        if (!made?.[0]) return
        files.push(made[0])
      }
      if (released) return say(`${items.length === 1 ? `“${items[0].name}” is` : 'These items are'} ready now: drag again to drop ${items.length === 1 ? 'it' : 'them'} somewhere.`)
      window.facet.fs.startDrag(files)
    } finally {
      window.removeEventListener('mouseup', onUp, true)
      // Windows' drag sends the page no end event: it's over once the mouse moves here with no button held.
      const over = (m: MouseEvent): void => {
        if (m.buttons) return
        draggingOut.current = false
        window.removeEventListener('mousemove', over, true)
      }
      window.addEventListener('mousemove', over, true)
    }
  }

  // ---------- keys and menus ----------

  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      const t = ev.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable="true"], .modal')) return
      if (!archive) return
      const k = ev.key
      if (k === 'Backspace' || (ev.altKey && k === 'ArrowUp')) up()
      else if (k === 'Enter' && selectedEntries.length === 1) void open(selectedEntries[0])
      else if (k === 'Delete' && selectedEntries.length && editable) setConfirmRemove(selectedEntries.map((x) => x.path))
      else if (k === 'F2' && selectedEntries.length === 1 && editable) setRenaming(selectedEntries[0].path)
      else if (k === 'F5') refresh()
      else if (ev.ctrlKey && k.toLowerCase() === 'a') setSelected(new Set(shown.map((x) => x.path)))
      else if (k === 'Escape') setSelected(new Set())
      else return
      ev.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const rowMenu = (ev: React.MouseEvent, e: FileEntry | null): void => {
    ev.preventDefault()
    if (e && !selected.has(e.path)) setSelected(new Set([e.path]))
    const items = e ? (selected.has(e.path) ? selectedEntries.map((x) => x.path) : [e.path]) : []
    const here = archive ? parentOf(archive) : ''
    setMenu({
      x: ev.clientX,
      y: ev.clientY,
      entries: e
        ? [
            { label: e.isDir ? 'Open' : 'Open with its app', icon: FolderOpen, run: () => void open(e) },
            null,
            { label: `Extract next to the archive`, icon: FolderDown, run: () => void extractTo(items, here) },
            { label: 'Extract to…', icon: FolderDown, run: () => void extractTo(items) },
            ...(editable
              ? [null, { label: 'Rename', icon: Pencil, keys: 'F2', run: () => setRenaming(e.path) }, { label: 'Delete', icon: Trash2, keys: 'Del', run: () => setConfirmRemove(items) }]
              : [])
          ]
        : [
            ...(editable
              ? [
                  { label: 'Add files…', icon: FilePlus, run: () => void pickAndAdd(false) },
                  { label: 'Add folders…', icon: FolderPlus, run: () => void pickAndAdd(true) },
                  { label: 'New folder', icon: Plus, run: () => void newFolder() },
                  null
                ]
              : []),
            { label: 'Extract all', icon: PackageOpen, run: () => void extractAll() },
            { label: 'Extract all to…', icon: FolderDown, run: () => void extractTo(null) }
          ]
    })
  }

  // ---------- views ----------

  const dialogs = (
    <>
      {compressItems && compressItems.length > 0 && <CompressDialog items={compressItems} dir={parentOf(compressItems[0].path)} onCancel={() => setCompressItems(null)} onCreate={(o) => void createArchive(o)} />}
      {pwAsk && (
        <PasswordDialog
          name={nameOf(pwAsk.archive)}
          error={pwAsk.error}
          busy={pwAsk.busy}
          onCancel={() => pwAsk.answer(false)}
          onSubmit={async (pw) => {
            setPwAsk({ ...pwAsk, busy: true, error: undefined })
            const r = await window.facet.archive.unlock(pwAsk.archive, pw)
            if (r.ok) pwAsk.answer(true)
            else setPwAsk({ ...pwAsk, busy: false, error: r.error })
          }}
        />
      )}
      {confirmRemove && (
        <div className="modal-backdrop" onClick={() => setConfirmRemove(null)} onKeyDown={(e) => e.key === 'Escape' && setConfirmRemove(null)}>
          <div className="modal" role="alertdialog" aria-label="Delete from the archive" onClick={(e) => e.stopPropagation()}>
            <h3>Delete {confirmRemove.length === 1 ? `“${nameOf(confirmRemove[0])}”` : `${confirmRemove.length} items`} from the archive?</h3>
            <p className="setting-hint">Archives have no Recycle Bin: this can't be undone.</p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirmRemove(null)}>
                Cancel
              </button>
              <button className="btn danger" autoFocus onClick={() => void remove(confirmRemove)}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
      {menu && <Menu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </>
  )

  if (!archive || !dir) {
    return (
      <>
        <TitleBar />
        <TextFieldMenus />
        <main className={`content zy-start${dropHint ? ' dropping' : ''}`} onDragOver={(e) => dragOver(e, '')} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropHint(null)} onDrop={(e) => dropFiles(e, null)}>
          <div className="app-welcome">
            <AppIcon app="archiver" size={72} tile />
            <h1>{APPS.archiver.name}</h1>
            <p className="setting-hint">{APPS.archiver.tagline}. Drop an archive here to open it, or files and folders to pack them.</p>
            <div className="app-welcome-actions">
              <button
                className="btn primary"
                onClick={async () => {
                  const [p] = await window.facet.fs.pick({ filters: [{ name: 'Archives', extensions: ARCHIVE_EXTS }] })
                  if (p) openArchive(p)
                }}
              >
                <PackageOpen size={15} /> Open archive
              </button>
              <button className="btn" onClick={() => void pack(false)}>
                <FilePlus size={15} /> Pack files…
              </button>
              <button className="btn" onClick={() => void pack(true)}>
                <FolderPlus size={15} /> Pack a folder…
              </button>
            </div>
            {notice && <p className={notice.error ? 'field-error' : 'setting-hint'}>{notice.text}</p>}
            {progress && <p className="setting-hint">{progress.label}…</p>}
          </div>
          {dropHint && <div className="zy-drop-veil">{dropHint}</div>}
          {dialogs}
        </main>
      </>
    )
  }

  const inner = dir.length > archive.length ? dir.slice(archive.length + 1).split(/[\\/]/) : []
  const crumbs = [{ label: nameOf(archive), path: archive }, ...inner.map((s, i) => ({ label: s, path: archive + SEP + inner.slice(0, i + 1).join(SEP) }))]
  const saved = totals && totals.archiveSize && totals.size ? Math.round((1 - totals.archiveSize / totals.size) * 100) : null
  const format = (archive.split('.').pop() ?? '').toUpperCase()
  const sortHead = (key: SortKey, label: string) => (
    <button className={`zy-col zy-col-${key}${sort.key === key ? ' sorted' : ''}`} onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }))}>
      {label}
      {sort.key === key && (sort.asc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  )

  return (
    <>
      <TitleBar />
      <TextFieldMenus />
      {/* The whole window takes drops, into the open folder; folders in the tree and the table take their own. */}
      <main
        className="content zy"
        onDragOver={(e) => dragOver(e, inner.length ? inner[inner.length - 1] : nameOf(archive))}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropHint(null)}
        onDrop={(e) => dropFiles(e, null)}
      >
        <div className="zy-toolbar" role="toolbar" aria-label="Archive">
          <button className="tool-btn labeled" onClick={() => void pickAndAdd(false)} disabled={!editable} title={editable ? 'Add files to this folder of the archive' : "This kind of archive can't be changed"}>
            <Plus size={15} /> Add
          </button>
          <button className="tool-btn labeled" onClick={() => void extractAll()} title="Extract everything into a folder next to the archive">
            <PackageOpen size={15} /> Extract all
          </button>
          <button className="tool-btn labeled" onClick={() => void extractTo(selectedEntries.length ? selectedEntries.map((x) => x.path) : null)} title={selectedEntries.length ? 'Extract the selected items to a folder you pick' : 'Extract everything to a folder you pick'}>
            <FolderDown size={15} /> Extract to…
          </button>
          <button className="tool-btn labeled" onClick={() => void test()} title="Check every file against its checksum">
            <ShieldCheck size={15} /> Test
          </button>
          <span className="toolbar-sep" />
          <button className="tool-btn" onClick={() => void newFolder()} disabled={!editable} aria-label="New folder" title="New folder">
            <FolderPlus size={16} />
          </button>
          <button className="tool-btn" onClick={() => selectedEntries.length === 1 && setRenaming(selectedEntries[0].path)} disabled={!editable || selectedEntries.length !== 1} aria-label="Rename (F2)" title="Rename (F2)">
            <Pencil size={16} />
          </button>
          <button className="tool-btn" onClick={() => setConfirmRemove(selectedEntries.map((x) => x.path))} disabled={!editable || !selectedEntries.length} aria-label="Delete (Del)" title="Delete from the archive (Del)">
            <Trash2 size={16} />
          </button>
          <span className="spacer" />
          <button className="tool-btn labeled" onClick={() => (setArchive(null), setDir(null), setEntries([]))} title="Close this archive">
            <X size={15} /> Close
          </button>
        </div>
        <nav className="zy-crumbs" aria-label="Folder in the archive">
          {crumbs.map((c, i) => (
            <span key={c.path}>
              {i > 0 && <ChevronRight size={12} className="dim" />}
              <button className={i === crumbs.length - 1 ? 'current' : ''} onClick={() => setDir(c.path)}>
                {c.label}
              </button>
            </span>
          ))}
        </nav>
        <div className="zy-body">
          <aside className="zy-tree" aria-label="Folders">
            <TreeNode path={archive} name={nameOf(archive)} depth={0} current={dir} open={treeOpen} version={version} onGo={setDir} onDragLabel={dragOver} onDropFiles={dropFiles} onToggle={(p) => setTreeOpen((s) => {
              const next = new Set(s)
              const k = p.toLowerCase()
              if (next.has(k)) next.delete(k)
              else next.add(k)
              return next
            })} />
          </aside>
          <section
            className={`zy-table${dropHint ? ' dropping' : ''}`}
            ref={tableRef}
            onScroll={measureView}
            role="grid"
            aria-label="Files in the archive"
            aria-rowcount={shown.length + 1}
            onContextMenu={(e) => e.target === e.currentTarget && rowMenu(e, null)}
            onMouseDown={(e) => e.target === e.currentTarget && setSelected(new Set())}
          >
            <div className="zy-row zy-head" role="row">
              {sortHead('name', 'Name')}
              {sortHead('size', 'Size')}
              {sortHead('type', 'Type')}
              {sortHead('modified', 'Modified')}
            </div>
            {error && <p className="zy-empty field-error">{error}</p>}
            {!error && !loading && shown.length === 0 && <p className="zy-empty">This folder is empty.{editable ? ' Drop files here to add them.' : ''}</p>}
            <div className="zy-rows" role="rowgroup" style={{ height: shown.length * ROW, paddingTop: Math.min(view.first, shown.length) * ROW }}>
            {shown.slice(view.first, view.first + view.count).map((e, i) => {
              const kind = kindOf(e)
              const Icon = KIND_ICON[kind]
              return (
                <div
                  key={e.path}
                  className={`zy-row${selected.has(e.path) ? ' selected' : ''}`}
                  role="row"
                  aria-rowindex={view.first + i + 2}
                  aria-selected={selected.has(e.path)}
                  draggable={renaming !== e.path}
                  onMouseDown={(ev) => ev.button === 0 && click(e, ev)}
                  onDoubleClick={() => void open(e)}
                  onContextMenu={(ev) => rowMenu(ev, e)}
                  onDragStart={(ev) => void dragOut(ev, e)}
                  onDragOver={(ev) => e.isDir && dragOver(ev, e.name)}
                  onDrop={(ev) => e.isDir && dropFiles(ev, e.path)}
                >
                  <span className="zy-cell zy-name">
                    <Icon size={16} color={KIND_COLOR[kind]} />
                    {renaming === e.path ? (
                      <input
                        className="zy-rename"
                        autoFocus
                        defaultValue={e.name}
                        onFocus={(ev) => {
                          const dot = e.isDir ? -1 : e.name.lastIndexOf('.')
                          ev.currentTarget.setSelectionRange(0, dot > 0 ? dot : e.name.length)
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') void rename(e, ev.currentTarget.value.trim())
                          else if (ev.key === 'Escape') setRenaming(null)
                        }}
                        onBlur={(ev) => void rename(e, ev.currentTarget.value.trim())}
                      />
                    ) : (
                      <span className="zy-label">{e.name}</span>
                    )}
                  </span>
                  <span className="zy-cell zy-size">{e.isDir ? '' : formatSize(e.size)}</span>
                  <span className="zy-cell zy-type">{typeLabel(e)}</span>
                  <span className="zy-cell zy-modified">{e.modified ? dateFmt.format(e.modified) : ''}</span>
                </div>
              )
            })}
            </div>
            {dropHint && <div className="zy-drop-hint">{dropHint}</div>}
          </section>
        </div>
        <footer className="zy-status" role="status">
          {progress ? (
            <span className="zy-progress">
              <span className="spinner small" /> {progress.label}
              {progress.percent >= 0 ? ` ${Math.round(progress.percent)}%` : '…'}
              <button className="link-btn" onClick={() => window.facet.archive.cancel()}>
                Cancel
              </button>
            </span>
          ) : notice ? (
            <span className={notice.error ? 'zy-notice error' : 'zy-notice'}>
              {notice.text}
              {notice.folder && (
                <>
                  {' '}
                  <button className="link-btn" onClick={() => void window.facet.fs.open(notice.folder!)}>
                    Open folder
                  </button>
                  <button className="link-btn" onClick={() => setNotice(null)} aria-label="Dismiss">
                    <X size={12} />
                  </button>
                </>
              )}
            </span>
          ) : (
            <span>
              {selectedEntries.length
                ? `${selectedEntries.length.toLocaleString()} selected${selectedSize ? ` · ${formatSize(selectedSize)}` : ''}`
                : `${shown.length.toLocaleString()} item${shown.length === 1 ? '' : 's'} here`}
            </span>
          )}
          <span className="spacer" />
          {totals && (
            <span className="zy-totals">
              {totals.more ? 'At least ' : ''}
              {totals.files.toLocaleString()} {totals.files === 1 ? 'file' : 'files'} · {totals.folders.toLocaleString()} {totals.folders === 1 ? 'folder' : 'folders'} · {formatSize(totals.size)}
              {saved !== null && saved > 0 ? ` · ${saved}% smaller` : ''}
            </span>
          )}
          <span className="zy-format">
            {!editable && <Lock size={11} />} {format}
            {!editable ? ' · read-only' : ''}
          </span>
        </footer>
        {dialogs}
      </main>
    </>
  )
}
