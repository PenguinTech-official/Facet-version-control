import type React from 'react'
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  GalleryHorizontalEnd as GalleryIcon,
  Palette,
  SquareTerminal,
  GitBranch,
  Folder,
  ChevronDown,
  FolderInput,
  BookmarkPlus,
  Shapes,
  StarOff,
  Star,
  Tag,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AppWindow,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ClipboardPaste,
  Code,
  Columns2,
  Globe,
  Copy,
  Files as DupIcon,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FileSearch,
  FilePlus,
  FileText,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  FolderTree,
  Forward,
  Home,
  Image as ImageIcon,
  Info,
  LayoutDashboard,
  LayoutGrid,
  Link,
  List,
  Monitor,
  Network,
  Music,
  PackageOpen,
  PanelRight,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Scissors,
  Search,
  Share2,
  ShieldCheck,
  SquareArrowOutUpRight,
  Trash2,
  Undo2,
  Video,
  X,
  type LucideIcon
} from 'lucide-react'
import { APPS } from '@shared/types'
import { formatSize, type FileEntry, type FileStat, type OpResult, type Place } from '@shared/fs'
import { ARCHIVE_EXTS, isArchiveName, type ArchiveProgress, type CreateOptions } from '@shared/archive'
import type { SearchEvent } from '@shared/search'
import { CompressDialog, PasswordDialog } from './ArchiveDialogs'
import { JobsCenter, useJobs } from './JobsPanel'
import { NetworkPage } from './NetworkPage'
import { AppIcon } from '../../components/AppIcon'
import { NETWORK, splitUnc } from '@shared/network'
import { RECYCLE, type GitStatus } from '@shared/vexa'
import { EscapeCloses, RecycleBinPage, recycleChanged } from './RecycleBin'
import { DiskUsage } from './DiskUsage'
import { Duplicates } from './Duplicates'
import { Compare } from './Compare'
import { BatchRename } from './BatchRename'
import { HomeStrip } from './HomeStrip'
import { FOLDER_COLORS, setFolderColor, useFolderColors } from './folderColors'
import { forgetVisit, frequentFolders, removeSearch, saveSearch, savedSearches, useSavedVersion, visitFolder, type SavedSearch } from './saved'
import { ChangeIconDialog } from './ChangeIcon'
import { ArchiveTree, HexView, looksBinary } from './Previews'
import { readExif, type PhotoInfo } from './exif'
import { isModel } from './modelExts'

/** three.js loads only when a model is shown. */
const ModelView = lazy(() => import('./ModelView'))
import { TAG_PREFIX, TAGS, isStarred, isTagPath, setTag, starred, tagCounts, tagInfo, tagLookup, taggedWith, toggleStar, useTagsVersion, type TagId } from './tags'

/** Files whose icon comes from Windows (an app's own icon); folders too, when desktop.ini gives them one. */
const SYSTEM_ICON_EXT = new Set(['exe', 'lnk', 'ico', 'msi', 'url', 'appref-ms', 'cpl', 'scr', 'com'])

/** A coloured dot that can stand in a menu where an icon goes. */
const tagDot = (color: string): LucideIcon =>
  (({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5" fill={color} />
    </svg>
  )) as unknown as LucideIcon

/** A tool over the folder view: what takes space (treemap) or duplicate files, for a folder or drive. */
type Tool = { kind: 'usage' | 'dups'; root: string } | { kind: 'compare'; root: string; other: string } | null

/** Recycles one or more items from a tool, with undo; false if it failed. */
async function trashFromTool(paths: string[], say: (m: string, error?: boolean) => void): Promise<boolean> {
  const r = await window.facet.fs.trash(paths)
  recycleChanged()
  if (!r.ok) {
    say(r.error, true)
    return false
  }
  record.trashed(paths)
  say(r.note ?? `Moved ${paths.length === 1 ? '1 item' : `${paths.length} items`} to the Recycle Bin`, !!r.note)
  return true
}

function ToolOverlay({ tool, onClose, onOpen, say }: { tool: Tool; onClose(): void; onOpen(p: string): void; say(m: string, error?: boolean): void }) {
  if (!tool) return null
  if (tool.kind === 'compare') return <Compare left={tool.root} right={tool.other} onClose={onClose} onOpen={(p) => (onClose(), onOpen(p))} say={say} />
  return tool.kind === 'usage' ? (
    <DiskUsage root={tool.root} onClose={onClose} onOpen={(p) => (onClose(), onOpen(p))} onTrash={(p) => trashFromTool([p], say)} />
  ) : (
    <Duplicates root={tool.root} onClose={onClose} onOpen={(p) => (onClose(), onOpen(p))} onTrash={(l) => trashFromTool(l, say)} />
  )
}
import { Menu, type MenuEntry } from '../../components/Menu'
import { TextFieldMenus } from '../../components/TextMenu'
import { ClashHost, transferFiles } from './Clash'
import { lastUndo, onUndoChange, record, undoHistory, undoLast } from './undo'
import { ImageViewer } from './ImageViewer'
import { PropertiesDialog } from './Properties'
import { FontView, OfficeView, QuickLook, isFont, isOffice } from './QuickLook'
import { NO_REFINEMENT, RefineButton, refineSummary, refineTest, type Refinement } from './Refine'
import type { ContentEvent, ContentHit } from '@shared/office'
import { isAmbiguous, isMedia as isMediaExt, isText, mediaUrl, formatTime } from '@shared/media'
import { TitleBar } from '../../components/TitleBar'
import { isTyping, useAppKeys, useModuleKeys } from '../../hooks/useShortcuts'
import type { Command } from '../../store'
import { useStore } from '../../store'
import { HardDrive, KIND_COLOR, KIND_ICON, kindOf, typeLabel } from './fileTypes'

interface SearchState {
  query: string
  roots: string[]
  hits: FileEntry[]
  /** The first results of this search have come (until then the previous search's results stay, so typing doesn't flicker). */
  fresh: boolean
  done: boolean
  total: number
  ms: number
  /** Names read so far, while folders are read for the first time. */
  scanned: number
  /** Answered from a saved index that's being checked again; better results follow. */
  stale: boolean
  error?: string
  /** A search inside files: what matched in each file, by path. */
  content?: boolean
  matches?: Record<string, ContentHit>
  /** Stopped at the most results it keeps. */
  limited?: boolean
}

/** Where a search result is, relative to the folder searched ("" when it's right in it). */
function locationOf(p: string, roots: string[]): string {
  const parent = parentOf(p).replace(/[\\/]+$/, '')
  for (const r of roots) {
    const root = r.replace(/[\\/]+$/, '')
    if (parent.toLowerCase() === root.toLowerCase()) return ''
    if (parent.toLowerCase().startsWith(root.toLowerCase() + '\\')) return parent.slice(root.length + 1)
  }
  return parent
}

const count = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

function searchStatus(s: SearchState): string {
  if (s.error) return s.error
  if (s.content) {
    if (!s.done) return `Searching inside files… ${count(s.hits.length, 'file')} found · ${s.scanned.toLocaleString()} read`
    const t = s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`
    return `${count(s.total, 'file')} with “${s.query}” · ${s.scanned.toLocaleString()} read · ${t}${s.limited ? ' · stopped early, refine the words' : ''}`
  }
  if (!s.done) return `Searching… ${count(s.hits.length, 'result')}${s.scanned ? ` · ${s.scanned.toLocaleString()} names read` : ''}`
  const time = s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`
  return `${count(s.total, 'result')}${s.total > s.hits.length ? ` (first ${s.hits.length.toLocaleString()} shown)` : ''} · ${time}${s.stale ? ' · checking for changes…' : ''}`
}

/** "" is the This PC view (drives). */
const THIS_PC = ''
const READ_ONLY = "Vexa can change ZIP, 7z, TAR and WIM archives only. Copy files out, or use Extract."

// Sizes the virtual list relies on; they must match .list-row, .grid-item and .files-list in styles.css.
const ROW_H = 32
const GRID_MIN_W = 112
const GRID_H = 132
const GRID_GAP = 4
const GALLERY_MIN_W = 200
const GALLERY_H = 180
const LIST_PAD_X = 8
const LIST_PAD_TOP = 4
const GRID_PAD_TOP = 10
/** Rows rendered above and below the visible ones, so fast scrolling doesn't show gaps. */
const OVERSCAN = 6

/** folder: search results, by the folder they're in. */
type SortKey = 'name' | 'modified' | 'size' | 'type' | 'folder'
interface Sort {
  key: SortKey
  asc: boolean
}

/** Each folder remembers its view and sort once you change them (like Explorer); others use the default. */
interface FolderView {
  view?: 'list' | 'grid' | 'gallery'
  sort?: Sort
}
const VIEWS_KEY = 'facet.vexa.folderViews'
const MAX_VIEWS = 400
function folderViews(): Record<string, FolderView> {
  try {
    const v = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}
function saveFolderView(p: string, patch: FolderView): void {
  const all = folderViews()
  const k = p.toLowerCase()
  const next = { ...all[k], ...patch }
  delete all[k] // newest last, so the oldest go first
  all[k] = next
  const keys = Object.keys(all)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_VIEWS))) delete all[old]
  localStorage.setItem(VIEWS_KEY, JSON.stringify(all))
}
/** Folder sizes in the Size column (on by default; the palette turns it off). */
const FOLDER_SIZES_KEY = 'facet.vexa.folderSizes'

const PLACE_ICON: Record<Place['kind'], LucideIcon> = {
  home: Home,
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  pictures: ImageIcon,
  music: Music,
  videos: Video,
  drive: HardDrive
}

/** Media by extension, except .ts/.mts files small enough to be code (opening checks the content). */
const isMedia = (p: string, size = 0): boolean => isMediaExt(p) && (!isAmbiguous(p) || size > 1024 * 1024)

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * Explorer's order for lowercased names: numbers by value ("file 2" before "file 10"). Plain ASCII names are compared
 * here, which is ~20x faster than Intl.Collator on a big folder's first sort; other names go to the collator.
 */
function naturalCompare(a: string, b: string): number {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const ca = a.charCodeAt(i)
    const cb = b.charCodeAt(j)
    if (ca > 127 || cb > 127) return collator.compare(a.slice(i), b.slice(j))
    const da = ca >= 48 && ca <= 57
    const db = cb >= 48 && cb <= 57
    if (da && db) {
      // Compare the two numbers: skip leading zeros, then the longer run is bigger, else digit by digit.
      let si = i
      let sj = j
      while (si < a.length && a.charCodeAt(si) === 48) si++
      while (sj < b.length && b.charCodeAt(sj) === 48) sj++
      let ei = si
      let ej = sj
      while (ei < a.length && a.charCodeAt(ei) >= 48 && a.charCodeAt(ei) <= 57) ei++
      while (ej < b.length && b.charCodeAt(ej) >= 48 && b.charCodeAt(ej) <= 57) ej++
      if (ei - si !== ej - sj) return ei - si - (ej - sj)
      for (let k = 0; k < ei - si; k++) {
        const d = a.charCodeAt(si + k) - b.charCodeAt(sj + k)
        if (d) return d
      }
      i = ei
      j = ej
      continue
    }
    if (ca !== cb && ASCII_RANK[ca] !== ASCII_RANK[cb]) return ASCII_RANK[ca] - ASCII_RANK[cb]
    i++
    j++
  }
  return a.length - i - (b.length - j)
}

/** Each ASCII character's place in the collator's order (punctuation, then digits, then letters; a = A). */
const ASCII_RANK = (() => {
  const chars = Array.from({ length: 128 }, (_, c) => String.fromCharCode(c))
  const order = [...chars].sort((x, y) => collator.compare(x, y))
  const rank = new Uint8Array(128)
  let r = 0
  order.forEach((ch, k) => {
    if (k > 0 && collator.compare(order[k - 1], ch) !== 0) r++
    rank[ch.charCodeAt(0)] = r
  })
  return rank
})()
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const sep = (p: string): string => (p.includes('/') && !p.includes('\\') ? '/' : '\\')
const join = (dir: string, name: string): string => (dir.endsWith('\\') || dir.endsWith('/') ? dir + name : dir + sep(dir) + name)

function parentOf(p: string): string {
  if (p === NETWORK || p === RECYCLE || isTagPath(p)) return THIS_PC
  // \\server\share's parent is \\server; \\server's is the Network page.
  const unc = splitUnc(p)
  if (unc && !unc.share) return NETWORK
  if (unc && p.replace(/[\\/]+$/, '').split(/[\\/]+/).filter(Boolean).length === 2) return `\\\\${unc.server}`
  const trimmed = p.replace(/[\\/]+$/, '')
  if (/^[a-z]:$/i.test(trimmed)) return THIS_PC // a drive's parent is This PC
  const i = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
  if (i < 0) return THIS_PC
  const up = trimmed.slice(0, i)
  return /^[a-z]:$/i.test(up) ? up + '\\' : up || '/'
}

function crumbs(p: string): { name: string; path: string }[] {
  if (!p) return []
  if (p === NETWORK) return [{ name: 'Network', path: NETWORK }]
  if (p === RECYCLE) return [{ name: 'Recycle Bin', path: RECYCLE }]
  if (isTagPath(p)) return [{ name: `${tagInfo(p.slice(TAG_PREFIX.length))?.name ?? ''} tag`, path: p }]
  const unc = splitUnc(p)
  if (unc) {
    // \\server\share\folder: SERVER > share > folder
    const parts = p.split(/[\\/]+/).filter(Boolean)
    let acc = `\\\\${parts[0]}`
    const out = [{ name: parts[0].toUpperCase(), path: acc }]
    for (const part of parts.slice(1)) {
      acc = `${acc}\\${part}`
      out.push({ name: part, path: acc })
    }
    return out
  }
  const parts = p.split(/[\\/]+/).filter(Boolean)
  const out: { name: string; path: string }[] = []
  let acc = p.startsWith('/') ? '/' : ''
  for (const [i, part] of parts.entries()) {
    acc = i === 0 ? (/^[a-z]:$/i.test(part) ? part + '\\' : acc + part) : join(acc, part)
    out.push({ name: i === 0 && /^[a-z]:$/i.test(part) ? `${part.toUpperCase()}\\` : part, path: acc })
  }
  return out
}

// ---------- drag and drop, as in Explorer ----------

type DropMode = 'move' | 'copy' | 'link'

/** What this window is dragging (a drag from another program isn't known until the drop). */
let dragSources: string[] | null = null
// A new click ends whatever drag came before (Windows' drag doesn't report its end to the page).
window.addEventListener('mousedown', () => (dragSources = null), true)

const volumeOf = (p: string): string => {
  const unc = splitUnc(p)
  return (unc ? `\\\\${unc.server}\\${unc.share ?? ''}` : p.slice(0, 2)).toLowerCase()
}
const isSep = (c: string | undefined): boolean => c === '\\' || c === '/'

/** Explorer's rule: on the same drive a drop moves, onto another it copies; Ctrl copies, Shift moves, Alt makes shortcuts. */
function dropMode(sources: string[] | null, dest: string, e: { ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): DropMode | null {
  if (e.altKey) return 'link'
  if (e.ctrlKey) return 'copy'
  if (e.shiftKey) return 'move'
  if (!sources?.length) return null
  return volumeOf(sources[0]) === volumeOf(dest) ? 'move' : 'copy'
}

/**
 * The drop effect to show: the one wanted when the drag offers it, else one it does offer. A drag only offering copy
 * (browsers, mail, and Windows' own drag started by Vexa) refuses the drop when the page asks for move.
 */
function effectFor(dt: DataTransfer, mode: DropMode | null): 'copy' | 'move' | 'link' {
  const allowed = dt.effectAllowed.toLowerCase()
  const ok = (x: string): boolean => allowed === 'all' || allowed === 'uninitialized' || allowed.includes(x)
  const want = mode ?? 'copy'
  if (ok(want)) return want
  return ok('copy') ? 'copy' : ok('move') ? 'move' : 'link'
}

/**
 * What a drop does. Vexa's own drags follow Explorer's drive rule; a drag from another app also has to be one it
 * offers, so a source that only allows copying (mail, browsers) is never moved away.
 */
function dropModeFor(e: React.DragEvent, sources: string[], dest: string, own: boolean): DropMode {
  const mode = dropMode(sources, dest, e) ?? 'copy'
  return own ? mode : effectFor(e.dataTransfer, mode)
}

/** Files, or a link or text from another app (saved as a .url or .txt file). */
const canDrop = (dt: DataTransfer): boolean => dt.types.includes('Files') || dt.types.includes('text/uri-list') || dt.types.includes('text/plain')

/** The files a drop brings: the dropped files, else what this window is dragging. */
function droppedPaths(dt: DataTransfer): string[] {
  const files = [...dt.files].map((f) => window.facet.fs.pathForFile(f)).filter(Boolean)
  return files.length ? files : (dragSources ?? [])
}

/** A link or text dropped from another app becomes a file in dest. */
function dropText(dt: DataTransfer, dest: string): Promise<OpResult> | null {
  const url = dt
    .getData('text/uri-list')
    .split(/\r?\n/)
    .find((l) => l && !l.startsWith('#'))
  if (url && /^(https?|ftp|mailto):/i.test(url)) {
    let name = 'Link'
    try {
      const u = new URL(url)
      name = (decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '') || u.hostname || 'Link').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().slice(0, 80) || 'Link'
    } catch {
      /* keep "Link" */
    }
    return window.facet.fs.newFile(dest, `${name}.url`, `[InternetShortcut]\r\nURL=${url}\r\n`)
  }
  const text = dt.getData('text/plain')
  if (!text) return null
  return window.facet.fs.newFile(dest, 'Dropped text.txt', text)
}

/** The sources that can go into dest: not dest itself or a folder holding it, and (moving) not already there. */
function droppable(sources: string[], dest: string, mode: DropMode): string[] {
  const d = dest.toLowerCase()
  return sources.filter((p) => {
    const s = p.toLowerCase()
    if (s === d || (d.startsWith(s) && isSep(d[s.length]))) return false
    return mode !== 'move' || parentOf(p).toLowerCase() !== d
  })
}

function dropFiles(sources: string[], dest: string, mode: DropMode): Promise<OpResult> | null {
  const list = droppable(sources, dest, mode)
  if (!list.length) return null
  if (mode !== 'link') return transferFiles(list, dest, mode === 'move')
  return window.facet.fs.shortcut(list, dest).then((r) => {
    if (r.ok) record.created(r.paths, r.paths?.length === 1 ? 'Create a shortcut' : 'Create shortcuts')
    return r
  })
}

const DROP_VERB: Record<DropMode, string> = { move: 'Move to', copy: 'Copy to', link: 'Create shortcut in' }

/** The label by the pointer while dragging over a folder. */
function DropHint({ hint }: { hint: { x: number; y: number; text: string } | null }) {
  if (!hint) return null
  return (
    <div className="vexa-drop-hint" style={{ left: hint.x + 14, top: hint.y + 18 }}>
      {hint.text}
    </div>
  )
}

interface Menu {
  x: number
  y: number
  /** Entry right-clicked; null for the folder background. */
  target: FileEntry | null
}

/** What a pane shows, for the other pane (copy / move across) and the tab row. */
export interface PaneInfo {
  path: string | null
  archive: string | null
  editable: boolean
}

export type Clipboard = { paths: string[]; cut: boolean; fromArchive?: boolean } | null

/** Search ids are unique across the window's panes (each pane's events are picked out by id). */
let nextSearchId = 1

interface PaneProps {
  /** The sidebar asked this tab to open a tool (n changes each time). */
  toolRequest?: { kind: 'usage' | 'dups'; root: string; n: number } | null
  /** Run a saved search (from the sidebar). */
  searchRequest?: { search: SavedSearch; n: number } | null
  /**
   * Zyvera, the archive manager: the same view, without the sidebar and kept inside one archive;
   * folders outside it open in Vexa.
   */
  zyvera?: boolean
  /** Watcher and search slot: the tab's id. */
  slot: string
  /** The folder to start in (null: the home folder). */
  initialPath: string | null
  /** Shown on screen (tabs that aren't shown stay mounted, keeping their history and selection). */
  visible: boolean
  /** The pane keys go to. */
  active: boolean
  /** Two panes side by side (the preview is hidden by default, copy/move go across). */
  split: boolean
  /** Which side this pane is on (0 left, 1 right): arrows on the copy/move buttons. */
  side: 0 | 1
  /** The other pane, when split. */
  other: PaneInfo | null
  /** A request to go somewhere (sidebar, "Open in the other pane"); n makes repeated requests distinct. */
  nav: { path: string; n: number } | null
  /** Bumped to list the folder again (the other pane changed it). */
  reload: number
  showJobs: boolean
  clipboard: Clipboard
  setClipboard(c: Clipboard): void
  extraCommands?: Command[]
  onInfo?(info: PaneInfo): void
  onActivate?(): void
  onOpenTab?(path: string): void
  onOpenOther?(path: string): void
  /** The other pane's folder changed (so it lists again: archives aren't watched). */
  onChangedOther?(): void
  /** Shown in the toolbar when there's no tab row (one tab): one pane or two. */
  onToggleSplit?(): void
}

export function Pane(props: PaneProps) {
  const { zyvera = false, slot, active, split, other } = props
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const launchFiles = useStore((s) => s.launch.files)
  /** Zyvera: the archive this window shows (null: the start screen). */
  const [zyveraRoot, setZyveraRoot] = useState<string | null>(zyvera ? (launchFiles[0] ?? null) : null)
  const zyveraRootRef = useRef(zyveraRoot)
  zyveraRootRef.current = zyveraRoot

  const [places, setPlaces] = useState<Place[]>([])
  const [path, setPath] = useState<string | null>(null)
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState<{ stack: string[]; i: number }>({ stack: [], i: -1 })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  /** The item the keyboard last moved to (Shift+arrows extend from the anchor to here). */
  const [cursor, setCursor] = useState<string | null>(null)
  const [sort, setSort] = useState<Sort>({ key: 'name', asc: true })
  /** This folder's own view, if it has one (else the default from Settings). */
  const [folderView, setFolderView] = useState<'list' | 'grid' | 'gallery' | null>(null)
  const [dirSizes, setDirSizes] = useState<Record<string, number | null>>({})
  const [tool, setTool] = useState<Tool>(null)
  const typeAhead = useRef({ text: '', at: 0 })
  const tagsVersion = useTagsVersion()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tagOf = useMemo(() => tagLookup(), [tagsVersion])
  const [sysIcons, setSysIcons] = useState<Record<string, string | null>>({})
  /** Several items selected and F2: the batch rename dialog. */
  const [batch, setBatch] = useState<FileEntry[] | null>(null)
  const [homeMenu, setHomeMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null)
  /** The toolbar's drop-down menus: undo history, Tag, Move to, Copy to. */
  const [barMenu, setBarMenu] = useState<{ x: number; y: number; label: string; entries: MenuEntry[] } | null>(null)
  const [undoLabels, setUndoLabels] = useState<string[]>(() => undoHistory())
  useEffect(() => onUndoChange(() => setUndoLabels(undoHistory())), [])
  /** The folder or shortcut whose icon is being changed. */
  const [iconFor, setIconFor] = useState<string | null>(null)
  const [folderSizesOn, setFolderSizesOn] = useState(() => localStorage.getItem(FOLDER_SIZES_KEY) !== '0')
  const [filter, setFilter] = useState('')
  /** The search box looks in every subfolder too (else it only filters this folder). Remembered. */
  const [deep, setDeep] = useState(() => localStorage.getItem('facet.vexa.searchDeep') !== '0')
  /** Results of searching subfolders: while the box has text and `deep` is on. */
  const [search, setSearch] = useState<SearchState | null>(null)
  /** The user sorted the results by a column (else they're best match first). */
  const [searchSorted, setSearchSorted] = useState(false)
  /** Bumped to search again (after a file operation changed what's there). */
  const [searchNonce, setSearchNonce] = useState(0)
  const searchId = useRef(0)
  /** An item to select and scroll to once its folder has loaded ("Open file location"). */
  const revealRef = useRef<string | null>(null)
  const [editingPath, setEditingPath] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  /** Shared by the window's panes. fromArchive: the items are inside an archive, so pasting extracts them. */
  const { clipboard, setClipboard } = props
  const [showPreview, setShowPreview] = useState(!split)
  /** Refine: type, size and date (this tab's, kept while you move between folders). */
  const [refine, setRefine] = useState<Refinement>(NO_REFINEMENT)
  /** Quick Look (Space): the index of the file shown in the list. */
  const [quick, setQuick] = useState<number | null>(null)
  /** The search box looks inside files (text, code, Office) instead of at names. */
  const [contents, setContents] = useState(false)
  useEffect(() => setShowPreview(!split), [split])
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  /** Shift+Delete: delete for good, after asking. */
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null)
  const [propsFor, setPropsFor] = useState<string[] | null>(null)
  const [driveMenu, setDriveMenu] = useState<{ x: number; y: number; place: Place } | null>(null)
  /** Dragging over this pane: where a drop would go, and the label by the pointer. */
  const [drop, setDrop] = useState<{ dest: string; x: number; y: number; text: string } | null>(null)
  /** The archive the current folder is in, or null for a normal folder. */
  const [archive, setArchive] = useState<string | null>(null)
  /** The archive can be changed (ZIP, 7z, TAR, WIM); RAR, ISO and the rest are read-only. */
  const [editable, setEditable] = useState(false)
  /** Items to put in a new archive ("Add to archive" dialog). */
  const [compressItems, setCompressItems] = useState<FileEntry[] | null>(null)
  /** Items to delete from the archive (permanently: confirm first). */
  const [confirmRemove, setConfirmRemove] = useState<string[] | null>(null)
  /** The password prompt; answer() settles the promise askPassword returned. */
  const [pwAsk, setPwAsk] = useState<{ archive: string; error?: string; busy?: boolean; answer(ok: boolean): void } | null>(null)
  const [progress, setProgress] = useState<ArchiveProgress | null>(null)
  const busy = useRef(0)
  // Copy, move, delete and archive jobs: a pill in the status bar and the list it opens.
  const [jobsOpen, setJobsOpen] = useState(false)
  const [dismissed, setDismissed] = useState<Set<number>>(new Set())
  const allJobs = useJobs((j) => j.state === 'failed' && setJobsOpen(true))
  const jobs = allJobs.filter((j) => !dismissed.has(j.id))
  const dismissJob = useCallback((id: number) => setDismissed((s) => new Set(s).add(id)), [])
  /** The PDF shown over the file list (path is a real file: inside an archive, the extracted copy). */
  const [viewer, setViewer] = useState<{ entry: FileEntry; path: string } | null>(null)
  /** The image viewer: every image in the folder, and the one shown. */
  const [images, setImages] = useState<{ list: FileEntry[]; index: number } | null>(null)

  const listRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)

  const say = (text: string, isError = false): void => setNotice({ text, error: isError })
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 4000)
    return () => clearTimeout(t)
  }, [notice])

  // ---------- loading ----------

  const refreshPlaces = useCallback(
    () =>
      window.facet.fs.places().then((ps) => {
        setPlaces(ps)
        return ps
      }),
    []
  )

  /** Shows the password prompt; true once the archive is unlocked, false if the user cancels. */
  const askPassword = useCallback(
    (archivePath: string): Promise<boolean> =>
      new Promise((resolve) => {
        setPwAsk({
          archive: archivePath,
          answer: (ok) => {
            setPwAsk(null)
            resolve(ok)
          }
        })
      }),
    []
  )

  const load = useCallback(
    async (dir: string, keepSelection = false): Promise<void> => {
      if (isTagPath(dir)) {
        // Everything with this tag, wherever it is (items that are gone are left out).
        setLoading(true)
        const stats = await Promise.all(taggedWith(dir.slice(TAG_PREFIX.length)).map((p) => window.facet.fs.stat(p)))
        if (pathRef.current !== null && pathRef.current !== dir) return
        setLoading(false)
        setEntries(
          stats
            .filter((x): x is FileStat => !!x)
            .map((x) => ({ name: x.name, path: x.path, isDir: x.isDir, size: x.isDir ? 0 : x.size, modified: x.modified, created: x.created, ext: x.isDir ? '' : (x.name.split('.').pop() ?? '').toLowerCase(), hidden: false, isLink: false }))
        )
        setError('')
        setArchive(null)
        setEditable(false)
        return
      }
      if (dir === THIS_PC || dir === NETWORK || dir === RECYCLE) {
        setEntries([])
        setError('')
        setArchive(null)
        setEditable(false)
        refreshPlaces()
        return
      }
      setLoading(true)
      const res = await window.facet.fs.list(dir)
      // Moved on while this slow folder (a network one) was listing: its answer is no longer wanted.
      if (pathRef.current !== null && pathRef.current !== dir) return
      setLoading(false)
      setEntries(res.entries)
      setError(res.error ?? '')
      setArchive(res.archive ?? null)
      setEditable(!!res.editable)
      if (!keepSelection) setSelected(new Set(revealRef.current ? [revealRef.current] : []))
      window.facet.fs.watch(dir, slot)
      // The Hub's recent list: Vexa's folders, Zyvera's archives (not every folder inside one).
      if (!res.error) {
        if (zyvera) {
          if (zyveraRootRef.current && dir.toLowerCase() === zyveraRootRef.current.toLowerCase()) window.facet.recent.add(dir)
        } else if (!res.archive) window.facet.recent.add(dir)
      }
      // A big folder came back with names only: fill in sizes and dates.
      if (res.partial) {
        const full = await window.facet.fs.list(dir, true)
        if (pathRef.current === dir && !full.error) setEntries(full.entries)
      }
      // A 7z with hidden file names: ask for the password, then list it.
      if (res.needsPassword && res.archive && (await askPassword(res.archive)) && pathRef.current === dir) return load(dir, keepSelection)
    },
    [refreshPlaces, askPassword]
  )

  const navigate = useCallback(
    (dir: string, push = true) => {
      // Zyvera stays inside its archive: anything outside opens in Vexa.
      const root = zyveraRootRef.current
      if (zyvera && root && dir.toLowerCase() !== root.toLowerCase() && !dir.toLowerCase().startsWith(root.toLowerCase() + '\\')) {
        if (dir && dir !== THIS_PC && dir !== NETWORK && dir !== RECYCLE) window.facet.openApp('files', [dir])
        return
      }
      setViewer(null)
      setImages(null)
      setQuick(null)
      setCursor(null)
      if (listRef.current) listRef.current.scrollTop = 0
      setPath(dir)
      setFilter('')
      setEditingPath(false)
      setRenaming(null)
      if (push) setHistory((h) => ({ stack: [...h.stack.slice(0, h.i + 1), dir], i: h.i + 1 }))
      load(dir)
    },
    [load]
  )

  useEffect(() => {
    // Start in the folder given on the command line, else the home folder.
    void refreshPlaces().then((ps) => {
      if (zyvera) {
        if (zyveraRootRef.current) navigate(zyveraRootRef.current)
        return
      }
      const start = props.initialPath ?? ps.find((p) => p.kind === 'home')?.path ?? THIS_PC
      navigate(start)
    })
    const onOpen = zyvera ? window.facet.onOpenFiles((files) => files[0] && navigate(files[0])) : undefined
    return () => {
      onOpen?.()
      // A closed tab: stop its watcher and search.
      window.facet.fs.watch('', slot)
      window.facet.search.cancel(slot)
      window.facet.content.cancel(slot)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Requests from outside: the sidebar, "Open in the other pane".
  useEffect(() => {
    if (props.nav) navigate(props.nav.path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.nav])

  useEffect(() => {
    if (props.toolRequest) setTool({ kind: props.toolRequest.kind, root: props.toolRequest.root })
  }, [props.toolRequest])
  useEffect(() => {
    if (props.reload && pathRef.current !== null) load(pathRef.current, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.reload])

  // Live refresh when the folder changes on disk.
  const pathRef = useRef(path)
  pathRef.current = path
  useEffect(
    () =>
      window.facet.fs.onChanged(async (dir, names) => {
        if (dir !== pathRef.current) return
        if (!names) return load(dir, true)
        // Only the changed files: a download growing in a 20,000-file folder shouldn't re-read all of them.
        const fresh = await window.facet.fs.entries(dir, names)
        if (dir !== pathRef.current) return
        setEntries((prev) => {
          const byName = new Map(prev.map((e) => [e.name.toLowerCase(), e]))
          names.forEach((n, i) => {
            const e = fresh[i]
            if (e) byName.set(n.toLowerCase(), e)
            else byName.delete(n.toLowerCase())
          })
          return [...byName.values()]
        })
      }),
    [load]
  )

  useEffect(() => {
    if (!active) return
    const name = path === THIS_PC ? 'This PC' : path === NETWORK ? 'Network' : path === RECYCLE ? 'Recycle Bin' : crumbs(path ?? '').pop()?.name
    const app = APPS[zyvera ? 'archiver' : 'files'].name
    document.title = name ? `${name} — ${app}` : app
  }, [path, active])

  // Tell the tab row and the other pane where this pane is.
  const onInfo = props.onInfo
  useEffect(() => onInfo?.({ path, archive, editable }), [path, archive, editable, onInfo])
  // The pane keys now go to: put the keyboard on its list.
  useEffect(() => {
    if (active && props.visible && split) listRef.current?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const go = (step: 1 | -1): void => {
    const i = history.i + step
    if (i < 0 || i >= history.stack.length) return
    setHistory({ ...history, i })
    navigate(history.stack[i], false)
  }
  const up = (): void => {
    if (path) navigate(parentOf(path))
  }

  // ---------- view ----------

  // ---------- search in subfolders ----------

  // The Network page and a computer's list of shared folders can only be filtered, not searched.
  const searchRoots = useMemo(() => (path === THIS_PC ? places.filter((p) => p.kind === 'drive').map((p) => p.path) : path && path !== NETWORK && path !== RECYCLE && !isTagPath(path) && !(splitUnc(path) && !splitUnc(path)?.share) ? [path] : []), [path, places])
  const searching = deep && !contents && !archive && path !== null && searchRoots.length > 0 && filter.trim().length > 0
  /** Inside files: a real folder (not This PC, the network list or an archive), two letters or more. */
  const canSearchContents = !archive && !!path && path !== THIS_PC && path !== NETWORK && path !== RECYCLE && !isTagPath(path) && !(splitUnc(path) && !splitUnc(path)?.share)
  const contentSearching = contents && canSearchContents && filter.trim().length >= 2

  // Inside files: after a longer pause than names (each search reads the files).
  useEffect(() => {
    if (!contentSearching || !path) {
      window.facet.content.cancel(slot)
      return
    }
    const query = filter.trim()
    const t = setTimeout(() => {
      const id = nextSearchId++
      searchId.current = id
      setSearch({ query, roots: [path], hits: [], fresh: true, done: false, total: 0, ms: 0, scanned: 0, stale: false, content: true, matches: {} })
      setSearchSorted(false)
      window.facet.content.start({ id, slot, root: path, query, hidden: settings.filesShowHidden })
    }, 400)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentSearching, filter, path, settings.filesShowHidden, searchNonce])

  useEffect(
    () =>
      window.facet.content.onEvent((e: ContentEvent) => {
        if (e.id !== searchId.current) return
        setSearch((s) => {
          if (!s || !s.content) return s
          if (e.kind === 'hits') {
            const matches = { ...s.matches }
            for (const h of e.hits) matches[h.entry.path] = h
            return { ...s, hits: [...s.hits, ...e.hits.map((h) => h.entry)], matches, scanned: e.scanned }
          }
          if (e.kind === 'done') return { ...s, done: true, total: e.total, scanned: e.scanned, ms: e.ms, limited: e.limited }
          return { ...s, done: true, error: e.error }
        })
      }),
    []
  )

  useEffect(() => {
    if (!searching && !contentSearching) {
      if (searchId.current) window.facet.search.cancel(slot)
      searchId.current = 0
      setSearch(null)
      setSearchSorted(false)
      setSort((s) => (s.key === 'folder' ? { key: 'name', asc: true } : s)) // folders have no Folder column
      return
    }
    if (contentSearching) return // the search inside files above runs it
    const query = filter.trim()
    // A short pause while typing; the folder's own matches show meanwhile.
    const t = setTimeout(() => {
      const id = nextSearchId++
      searchId.current = id
      setSearch((s) => ({ query, roots: searchRoots, hits: s?.hits ?? [], fresh: false, done: false, total: 0, ms: 0, scanned: 0, stale: false }))
      window.facet.search.start({ id, roots: searchRoots, query, hidden: settings.filesShowHidden, slot })
    }, 50)
    return () => clearTimeout(t)
  }, [searching, filter, searchRoots, settings.filesShowHidden, searchNonce])

  useEffect(
    () =>
      window.facet.search.onEvent((e: SearchEvent) => {
        if (e.id !== searchId.current) return
        setSearch((s) => {
          if (!s) return s
          if (e.kind === 'hits') return { ...s, hits: s.fresh ? [...s.hits, ...e.hits] : e.hits, fresh: true, scanned: e.scanned }
          if (e.kind === 'progress') return { ...s, hits: s.fresh ? s.hits : [], fresh: true, scanned: e.scanned }
          if (e.kind === 'done') return { ...s, hits: e.hits, fresh: true, done: true, total: e.total, ms: e.ms, stale: e.stale }
          if (e.kind === 'details') {
            const byPath = new Map(e.entries.map((x) => [x.path, x]))
            return { ...s, hits: s.hits.map((h) => byPath.get(h.path) ?? h) }
          }
          return { ...s, done: true, error: e.error }
        })
      }),
    []
  )

  /** Goes to the folder a search result is in, with it selected. */
  const openLocation = (p: string): void => {
    revealRef.current = p
    navigate(parentOf(p))
  }

  /** Searches again shortly (after a file operation: the index sees the change through its watcher). */
  const refreshSearch = (): void => {
    if (search) setTimeout(() => setSearchNonce((n) => n + 1), 250)
  }

  const refined = useMemo(() => refineTest(refine), [refine])
  const shown = useMemo(() => {
    if (search && !searchSorted) return refined ? search.hits.filter(refined) : search.hits // best match first
    const q = filter.trim().toLowerCase()
    // While typing two letters or more for a search inside files, the folder's own names aren't a match list.
    const byName = contents ? '' : q
    let list = search ? search.hits : entries.filter((e) => (settings.filesShowHidden || !e.hidden) && (!byName || e.name.toLowerCase().includes(byName)))
    if (refined) list = list.filter(refined)
    const dir = sort.asc ? 1 : -1
    // Work out each sort key once, not on every comparison (a 20,000-file folder makes ~300,000 of them).
    const keyed = list.map((e) => ({ e, name: e.name.toLowerCase(), type: sort.key === 'type' ? typeLabel(e) : sort.key === 'folder' ? parentOf(e.path).toLowerCase() : '' }))
    keyed.sort((x, y) => {
      const a = x.e
      const b = y.e
      if (sort.key !== 'folder' && sort.key !== 'size' && a.isDir !== b.isDir) return a.isDir ? -1 : 1 // folders first (by size: mixed, biggest first)
      let c = 0
      if (sort.key === 'modified') c = a.modified - b.modified
      else if (sort.key === 'size') c = (a.isDir ? (dirSizes[a.path] ?? -1) : a.size) - (b.isDir ? (dirSizes[b.path] ?? -1) : b.size)
      else if (sort.key === 'type') c = x.type < y.type ? -1 : x.type > y.type ? 1 : 0
      else if (sort.key === 'folder') c = naturalCompare(x.type, y.type)
      return (c || naturalCompare(x.name, y.name)) * dir
    })
    return keyed.map((k) => k.e)
  }, [entries, filter, sort, settings.filesShowHidden, search, searchSorted, refined, contents, sort.key === 'size' ? dirSizes : null])

  /** Position of each shown entry, by path. */
  const indexOf = useMemo(() => new Map(shown.map((e, i) => [e.path, i])), [shown])
  /** The list is in a column's order (search results start in best-match order). */
  const sorted = !search || searchSorted
  const selectedEntries = useMemo(() => shown.filter((e) => selected.has(e.path)), [shown, selected])
  const focus = selectedEntries.length === 1 ? selectedEntries[0] : null
  const cutPaths = useMemo(() => new Set(clipboard?.cut ? clipboard.paths : []), [clipboard])

  // ---------- virtual list: only the rows in view (plus a margin) are rendered ----------

  const viewMode = folderView ?? settings.filesView
  const gallery = viewMode === 'gallery'
  const listView = viewMode !== 'grid' && !gallery
  const setView = (v: 'list' | 'grid' | 'gallery'): void => {
    setFolderView(v)
    if (path && !search) saveFolderView(path, { view: v })
  }
  const headRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ top: 0, height: 600, width: 800 })
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    let frame = 0
    const measure = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setViewport({ top: el.scrollTop, height: el.clientHeight, width: el.clientWidth }))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    el.addEventListener('scroll', measure, { passive: true })
    measure()
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [])
  const cols = listView ? 1 : Math.max(1, Math.floor((viewport.width - LIST_PAD_X * 2 + GRID_GAP) / ((gallery ? GALLERY_MIN_W : GRID_MIN_W) + GRID_GAP)))
  const rowH = listView ? ROW_H : (gallery ? GALLERY_H : GRID_H) + GRID_GAP
  /** Space above the first row: the list padding, plus the column headers in details view. */
  const headH = listView ? LIST_PAD_TOP + (headRef.current?.offsetHeight ?? 31) + 2 : GRID_PAD_TOP
  const totalRows = Math.ceil(shown.length / cols)
  const firstRow = Math.max(0, Math.floor((viewport.top - headH) / rowH) - OVERSCAN)
  const lastRow = Math.min(totalRows, Math.ceil((viewport.top + viewport.height - headH) / rowH) + OVERSCAN)
  const visible = shown.slice(firstRow * cols, lastRow * cols)

  /** Scrolls just enough to show the entry at index i. */
  const scrollToIndex = (i: number): void => {
    const el = listRef.current
    if (!el || i < 0) return
    const top = headH + Math.floor(i / cols) * rowH
    const stickyHead = listView ? headH : 0
    if (top - stickyHead < el.scrollTop) el.scrollTop = top - stickyHead
    else if (top + rowH > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH - el.clientHeight
  }
  const scrollToPath = (p: string): void => scrollToIndex(indexOf.get(p) ?? -1)
  // An item being renamed (a new folder, a new archive) must be on screen to show its name box.
  useEffect(() => {
    if (renaming) scrollToPath(renaming)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renaming, indexOf])
  // "Open file location": once the folder is listed, show the item.
  useEffect(() => {
    const p = revealRef.current
    if (!p || !indexOf.has(p)) return
    revealRef.current = null
    setAnchor(p)
    setCursor(p)
    scrollToPath(p)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexOf])

  const setSortKey = (key: SortKey): void => {
    // Search results start best match first; the first click sorts them by that column.
    if (search && !searchSorted) {
      setSearchSorted(true)
      setSort({ key, asc: key === 'name' || key === 'type' })
      return
    }
    const next = { key, asc: sort.key === key ? !sort.asc : key === 'name' || key === 'type' }
    setSort(next)
    if (path && !search && key !== 'folder') saveFolderView(path, { sort: next })
  }

  const folderColors = useFolderColors()

  /** Git state when this folder is in a repository (option B: coloured names and a Git column). */
  const [git, setGit] = useState<GitStatus | null>(null)
  useEffect(() => {
    if (!path || archive || !/^[a-z]:\\/i.test(path)) return setGit(null)
    let live = true
    const t = setTimeout(() => void window.facet.vexa.git(path).then((g) => live && setGit(g)), 150)
    return () => {
      live = false
      clearTimeout(t)
    }
    // Entries change after every reload, so the status follows renames and edits.
  }, [path, archive, entries])
  const gitOf = (p: string): string | undefined => (git ? (git.files[p.toLowerCase()] ?? git.dirs[p.toLowerCase()]) : undefined)
  const showGit = !!git && !search

  const isHome = !!path && places.some((p) => p.kind === 'home' && p.path.toLowerCase() === path.toLowerCase())

  // Folders opened often show on Home.
  useEffect(() => {
    if (path && /^[a-z]:\\|^\\\\/i.test(path) && !archive) visitFolder(path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // A saved search clicked in the sidebar: go to its folder and search again.
  useEffect(() => {
    const r = props.searchRequest
    if (!r) return
    navigate(r.search.root)
    setContents(r.search.content)
    setRefine(r.search.refine)
    if (!r.search.content) {
      setDeep(true)
      localStorage.setItem('facet.vexa.searchDeep', '1')
    }
    setFilter(r.search.query)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.searchRequest])

  // A tag page follows tag changes.
  useEffect(() => {
    if (path && isTagPath(path)) void load(path, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagsVersion])

  // Apps (.exe, shortcuts) and folders with an icon of their own show Windows' icon.
  useEffect(() => {
    if (!path || archive || splitUnc(path) || places.some((p) => p.remote && path.toLowerCase().startsWith(p.path.toLowerCase()))) return
    const want = entries.filter((e) => (e.isDir ? !e.isLink : SYSTEM_ICON_EXT.has(e.ext)) && !(e.path in sysIcons)).slice(0, 300)
    if (!want.length) return
    let stop = false
    void window.facet.vexa.icons(want.map((e) => ({ path: e.path, isDir: e.isDir }))).then((r) => !stop && setSysIcons((s) => ({ ...s, ...r })))
    return () => {
      stop = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, path, archive])

  // A folder's own view and sort come back when it's opened.
  useEffect(() => {
    if (path === null) return
    const v = folderViews()[path.toLowerCase()]
    setFolderView(v?.view ?? null)
    setSort(v?.sort ?? { key: 'name', asc: true })
  }, [path])

  // Folder sizes for the Size column, a few at a time (not on network folders: too slow there).
  useEffect(() => {
    if (!folderSizesOn || !path || archive || search || path === THIS_PC || path === NETWORK || path === RECYCLE || splitUnc(path)) return
    if (places.some((p) => p.remote && path.toLowerCase().startsWith(p.path.toLowerCase()))) return
    const dirs = entries.filter((e) => e.isDir && !e.isLink).map((e) => e.path)
    let stop = false
    void (async () => {
      for (let i = 0; i < dirs.length && !stop; i += 6) {
        const r = await window.facet.vexa.folderSizes(dirs.slice(i, i + 6))
        if (!stop) setDirSizes((s) => ({ ...s, ...r }))
      }
    })()
    return () => {
      stop = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, path, archive, search, folderSizesOn])

  // ---------- selection ----------

  const select = (e: FileEntry, ev: React.MouseEvent | React.KeyboardEvent): void => {
    if (ev.shiftKey && anchor) {
      const a = indexOf.get(anchor) ?? 0
      const b = indexOf.get(e.path) ?? 0
      const [lo, hi] = a < b ? [a, b] : [b, a]
      const range = shown.slice(lo, hi + 1).map((x) => x.path)
      setSelected(new Set(ev.ctrlKey ? [...selected, ...range] : range))
      setCursor(e.path)
      return
    }
    setCursor(e.path)
    if (ev.ctrlKey || ev.metaKey) {
      const next = new Set(selected)
      if (next.has(e.path)) next.delete(e.path)
      else next.add(e.path)
      setSelected(next)
    } else setSelected(new Set([e.path]))
    setAnchor(e.path)
  }

  const moveSelection = (step: number, ev: KeyboardEvent): void => {
    if (!shown.length) return
    // Move from the cursor (the item last moved to), so Shift+Down keeps growing the range from the anchor.
    const from = cursor ?? anchor
    const cur = from ? indexOf.get(from) ?? -1 : -1
    const i = Math.max(0, Math.min(shown.length - 1, cur < 0 ? 0 : cur + step))
    const e = shown[i]
    if (ev.shiftKey && anchor) {
      const a = indexOf.get(anchor) ?? i
      const [lo, hi] = a < i ? [a, i] : [i, a]
      setSelected(new Set(shown.slice(lo, hi + 1).map((x) => x.path)))
    } else {
      setSelected(new Set([e.path]))
      setAnchor(e.path)
    }
    setCursor(e.path)
    scrollToIndex(i)
  }

  // ---------- actions ----------

  /**
   * Runs an archive job with progress in the status bar; resolves to the paths it made, or null if it failed.
   * If the archive turns out to need a password, asks for it and runs the job again.
   */
  const job = async (label: string, start: () => Promise<OpResult>, done?: string): Promise<string[] | null> => {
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
      if (done) say(done)
      if (path) load(path, true)
      return r.paths ?? []
    } finally {
      if (--busy.current === 0) setProgress(null)
    }
  }
  useEffect(() => window.facet.archive.onProgress((p) => busy.current > 0 && setProgress(p)), [])

  /** A real file for an entry: inside an archive, a temporary extracted copy. */
  const realPath = async (e: FileEntry): Promise<string | null> => (archive ? ((await job('Opening', () => window.facet.archive.open(e.path)))?.[0] ?? null) : e.path)

  const open = async (e: FileEntry): Promise<void> => {
    if (e.isDir) return navigate(e.path)
    if (isArchiveName(e.name) && !archive) return navigate(e.path) // archives open like folders
    if (kindOf(e) === 'image') {
      // Browse every image in the folder, in the order shown (the viewer extracts them from archives one by one).
      const list = shown.filter((x) => kindOf(x) === 'image')
      return setImages({ list, index: Math.max(0, list.findIndex((x) => x.path === e.path)) })
    }
    const p = await realPath(e)
    if (!p) return
    if (isArchiveName(e.name)) return navigate(p) // an archive inside an archive: browse the extracted copy
    if (kindOf(e) === 'pdf') return setViewer({ entry: e, path: p })
    if (isAmbiguous(p)) {
      // .ts / .mts: binary means video, text means TypeScript.
      const text = await window.facet.fs.readText(p, 4096)
      return window.facet.openApp(text ? 'editor' : 'player', [p])
    }
    if (isMedia(p)) return window.facet.openApp('player', [p])
    if (isText(p)) return window.facet.openApp('editor', [p])
    const err = await window.facet.fs.open(p)
    if (err) say(err, true)
  }

  const openDefault = async (list: FileEntry[]): Promise<void> => {
    for (const e of list.slice(0, 10)) {
      const p = await realPath(e)
      const err = p && (await window.facet.fs.open(p))
      if (err) say(err, true)
    }
  }

  const items = (n: number): string => (n === 1 ? '1 item' : `${n} items`)

  /** Extracts the selected items (inside an archive) or the selected archives (outside) into a folder the user picks. */
  const extractTo = async (list: FileEntry[]): Promise<void> => {
    const [dest] = await window.facet.fs.pick({ folders: true })
    if (!dest) return
    const name = dest.split(/[\\/]/).filter(Boolean).pop() ?? dest
    if (archive) {
      await job('Extracting', () => window.facet.archive.extract(list.map((e) => e.path), dest), `Extracted ${items(list.length)} to ${name}`)
      return
    }
    for (const e of list.filter((x) => !x.isDir && isArchiveName(x.name))) {
      if (!(await job('Extracting', () => window.facet.archive.extractAll(e.path, dest), `Extracted ${e.name} to ${name}`))) return
    }
  }

  /** Extracts archives into a folder named after each one, next to it. Inside an archive: the whole archive. */
  const extractHere = async (list: FileEntry[]): Promise<void> => {
    const targets = archive ? [archive] : list.filter((x) => !x.isDir && isArchiveName(x.name)).map((x) => x.path)
    let made: string[] = []
    for (const a of targets) {
      const r = await job('Extracting', () => window.facet.archive.extractAll(a), `Extracted ${a.split(/[\\/]/).pop()}`)
      if (!r) return
      made = [...made, ...r]
    }
    if (!archive && made.length) setSelected(new Set(made))
  }

  /** Makes a new archive. quick: a ZIP next to the items, named like Explorer does, then rename it. */
  const compress = async (list: FileEntry[], opts?: CreateOptions): Promise<void> => {
    if (archive) return say('Extract these files first, then compress them.', true)
    if (!list.length) return
    setCompressItems(null)
    const quick = !opts
    const made = await job('Compressing', () => window.facet.archive.create(list.map((e) => e.path), opts ?? { name: '', format: 'zip', level: 5 }))
    const first = made?.[0]
    if (!first) return
    const inHere = path && parentOf(first).toLowerCase() === path.toLowerCase()
    if (inHere) {
      setSelected(new Set([first]))
      setAnchor(first)
      if (quick) setRenaming(first) // like Explorer: name the new ZIP right away
    }
    if (!quick) say(`Created ${first.split(/[\\/]/).pop()}${inHere ? '' : ` in ${parentOf(first)}`}`)
  }

  const testArchive = async (archivePath: string): Promise<void> => {
    const name = archivePath.split(/[\\/]/).pop()
    await job('Testing', () => window.facet.archive.test(archivePath), `${name}: no errors found`)
  }

  /** Puts files (from disk or another archive) into the archive folder shown. cut: then moves the originals to the Recycle Bin. */
  const addToArchive = async (paths: string[], cut = false): Promise<void> => {
    if (!path || !archive) return
    if (!editable) return say(READ_ONLY, true)
    if (!paths.length) return
    const made = await job('Adding', () => window.facet.archive.add(paths, path), `Added ${items(paths.length)} to ${archive.split(/[\\/]/).pop()}`)
    if (!made) return
    setSelected(new Set(made))
    if (cut) await window.facet.fs.trash(paths.filter((p) => !p.toLowerCase().startsWith(archive.toLowerCase() + '\\')))
  }

  const removeFromArchive = async (paths: string[]): Promise<void> => {
    setConfirmRemove(null)
    await job('Deleting', () => window.facet.archive.remove(paths), `Deleted ${items(paths.length)} from the archive`)
  }

  const run = async (p: Promise<{ ok: boolean; error?: string; paths?: string[] }>, done?: string): Promise<string[] | null> => {
    const r = (await p) as { ok: true; paths?: string[]; note?: string } | { ok: false; error: string }
    if (!r.ok) {
      // Cancelled from the progress panel: what finished stays, so show it.
      if (r.error === 'Cancelled.') say('Cancelled')
      else say(r.error, true)
      if (path) load(path, true)
      return null
    }
    if (r.note) say(r.note, true)
    else if (done) say(done)
    if (path) load(path, true)
    refreshSearch()
    return r.paths ?? []
  }

  const newFolder = async (): Promise<void> => {
    if (!path || isTagPath(path)) return
    setFilter('') // the new folder is made here, not among search results
    if (archive && !editable) return say(READ_ONLY, true)
    const made = archive ? await job('Adding', () => window.facet.archive.mkdir(path, 'New folder')) : await run(window.facet.fs.mkdir(path, 'New folder'))
    if (made?.[0] && !archive) record.created(made, 'New folder')
    if (made?.[0]) {
      setSelected(new Set([made[0]]))
      setRenaming(made[0])
    }
  }
  const newFile = async (): Promise<void> => {
    if (!path || isTagPath(path)) return
    setFilter('')
    if (archive) return say('To add a file to an archive, make it in a folder, then copy it in.', true)
    const made = await run(window.facet.fs.newFile(path, 'New text file.txt'))
    if (made?.[0]) record.created(made, 'New file')
    if (made?.[0]) {
      setSelected(new Set([made[0]]))
      setRenaming(made[0])
    }
  }

  const rename = async (e: FileEntry, name: string): Promise<void> => {
    setRenaming(null)
    if (!name.trim() || name === e.name) return
    const r = archive ? await job('Renaming', () => window.facet.archive.rename(e.path, name.trim())) : await run(window.facet.fs.rename(e.path, name.trim()))
    if (r?.[0]) setSelected(new Set([r[0]]))
    if (r?.[0] && !archive) record.renamed(e.path, r[0])
  }

  /**
   * Like Explorer: click the name of the item that's already the only one selected, wait a moment, and it's
   * renamed in place. A double-click, a drag or another click in between cancels it.
   */
  const slowClick = useRef<{ timer: ReturnType<typeof setTimeout> | null; path: string } | null>(null)
  const cancelSlowClick = (): void => {
    if (slowClick.current?.timer) clearTimeout(slowClick.current.timer)
    slowClick.current = null
  }
  const armSlowClick = (e: FileEntry, ev: React.MouseEvent): void => {
    const was = slowClick.current
    cancelSlowClick()
    if (was) return // a second click soon after: a double-click, not a rename
    const onName = !!(ev.target as HTMLElement).closest('.item-name')
    const alone = selected.size === 1 && selected.has(e.path)
    if (!onName || !alone || ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.altKey || (archive && !editable) || renaming || !path || isTagPath(path)) return
    const x = ev.clientX
    const y = ev.clientY
    const up = (u: MouseEvent): void => {
      window.removeEventListener('mouseup', up, true)
      if (slowClick.current?.path !== e.path) return
      if (Math.abs(u.clientX - x) > 4 || Math.abs(u.clientY - y) > 4) return cancelSlowClick()
      slowClick.current.timer = setTimeout(() => {
        slowClick.current = null
        startRename(e)
      }, 600)
    }
    slowClick.current = { timer: null, path: e.path }
    window.addEventListener('mouseup', up, true)
  }
  useEffect(() => cancelSlowClick, [path])

  /** F2: one item is renamed in place; several get the batch rename dialog. */
  const renameSelection = (): void => {
    if (selectedEntries.length > 1 && !archive && !search) setBatch(selectedEntries)
    else startRename(focus ?? selectedEntries[0] ?? null)
  }

  const startRename = (e: FileEntry | null): void => {
    if (!e) return
    if (archive && !editable) return say(READ_ONLY, true)
    setRenaming(e.path)
  }

  const trash = async (paths: string[]): Promise<void> => {
    setConfirmDelete(null)
    if (!paths.length) return
    if (archive) {
      // Archives have no Recycle Bin: ask first.
      if (!editable) return say(READ_ONLY, true)
      return setConfirmRemove(paths)
    }
    if (await run(window.facet.fs.trash(paths), `Moved ${paths.length === 1 ? '1 item' : `${paths.length} items`} to the Recycle Bin`)) record.trashed(paths)
    recycleChanged()
  }

  /** Ctrl+Z: puts back the last change made in this window. */
  /** Move to… / Copy to…: a folder opened often, a place, or one picked. */
  const sendTo = (ev: React.MouseEvent<HTMLButtonElement>, move: boolean): void => {
    const r = ev.currentTarget.getBoundingClientRect()
    const list = selectedEntries.map((x) => x.path)
    const n = list.length
    const go = (dest: string): void => {
      const name = dest.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || dest
      void run(transferFiles(list, dest, move), `${move ? 'Moved' : 'Copied'} ${n.toLocaleString()} items to ${name}`)
    }
    const folderName = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
    const known = places.filter((p) => p.kind !== 'drive' && p.path.toLowerCase() !== path?.toLowerCase())
    const inside = (p: string): boolean => list.some((x) => p.toLowerCase() === x.toLowerCase() || p.toLowerCase().startsWith(x.toLowerCase() + '\\'))
    const freq = frequentFolders(12, [...places.map((p) => p.path), ...(path ? [path] : [])]).filter((p) => !inside(p)).slice(0, 6)
    setBarMenu({
      x: r.left,
      y: r.bottom + 4,
      label: move ? 'Move to' : 'Copy to',
      entries: [
        ...freq.map((p) => ({ label: folderName(p), icon: Folder, run: () => go(p) })),
        ...(freq.length ? [null] : []),
        ...known.map((p) => ({ label: p.name, icon: PLACE_ICON[p.kind], run: () => go(p.path) })),
        null,
        {
          label: 'Choose a folder…',
          icon: FolderOpen,
          run: () => void window.facet.fs.pick({ folders: true }).then(([d]) => d && go(d))
        }
      ]
    })
  }

  /** Undoes the newest step, or (from the history menu) the newest n steps, stopping at the first that fails. */
  const undo = async (n = 1): Promise<void> => {
    let done = 0
    let last = ''
    for (let i = 0; i < n; i++) {
      const r = await undoLast()
      if (!r) {
        if (!done) say('Nothing to undo.')
        break
      }
      if (!r.result.ok) {
        say(r.result.error === 'Cancelled.' ? 'Cancelled' : `Couldn't undo “${r.label}”: ${r.result.error}`, true)
        done = -1
        break
      }
      done++
      last = r.result.note ?? `Undid: ${r.label}`
    }
    if (done > 0) say(done === 1 ? last : `Undid ${done} steps`)
    if (path) load(path, true)
    refreshSearch()
    recycleChanged()
  }

  /** Delete or the Delete key: the Recycle Bin; with Shift held, permanently (asked first). Archives always ask. */
  const remove = (paths: string[], shift = false): void => {
    if (shift && !archive && paths.length) setConfirmDelete(paths)
    else void trash(paths)
  }

  /** Where a drop lands: the folder under the pointer (not one being dragged), else the folder shown. */
  const dropAt = (e: React.DragEvent): { dest: string; name: string } | null => {
    if (!path || path === THIS_PC || path === NETWORK || path === RECYCLE || isTagPath(path) || search) return null
    if (archive) return editable ? { dest: path, name: tabLabel(path) } : null
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-path]')
    const i = row?.dataset.path ? indexOf.get(row.dataset.path) : undefined
    const hit = i !== undefined ? shown[i] : null
    if (hit?.isDir && !dragSources?.includes(hit.path)) return { dest: hit.path, name: hit.name }
    return { dest: path, name: tabLabel(path) }
  }

  /** Gone for good (asked first); what's in use is skipped. */
  const deleteForever = async (paths: string[]): Promise<void> => {
    setConfirmDelete(null)
    if (!paths.length) return
    await run(window.facet.fs.deleteForever(paths), `Deleted ${paths.length === 1 ? '1 item' : `${paths.length} items`}`)
  }

  /** The drive Windows runs from (the home folder's): never offered for Format. */
  const systemDrive = places.find((p) => p.kind === 'home')?.path.slice(0, 2).toUpperCase()

  /** Share: a new e-mail in Elaris with the files attached (folders can't be attached). */
  const share = (entries: FileEntry[]): void => {
    const files = entries.filter((e) => !e.isDir).map((e) => e.path)
    if (!files.length) return say("Folders can't be attached. Compress the folder to ZIP first, then share the ZIP.", true)
    window.facet.openApp('mail', files)
    if (files.length < entries.length) say('Folders were left out: only files can be attached.')
  }

  const makeShortcuts = async (entries: FileEntry[]): Promise<void> => {
    const r = await window.facet.fs.shortcut(entries.map((e) => e.path))
    if (!r.ok) return say(r.error, true)
    record.created(r.paths, r.paths?.length === 1 ? 'Create a shortcut' : 'Create shortcuts')
    if (path) load(path, true)
    say(r.paths?.length === 1 ? `Created “${r.paths[0].split(/[/\\]/).pop()}”` : `Created ${r.paths?.length} shortcuts`)
  }

  const copy = (cut: boolean): void => {
    const paths = selectedEntries.map((e) => e.path)
    if (!paths.length) return
    if (cut && archive) return say('Files in an archive can be copied, not cut. Delete them after pasting.', true)
    setClipboard({ paths, cut, fromArchive: !!archive })
    say(`${cut ? 'Cut' : 'Copied'} ${paths.length === 1 ? selectedEntries[0].name : `${paths.length} items`}`)
  }

  const paste = async (): Promise<void> => {
    if (!clipboard || !path) return
    if (archive) {
      await addToArchive(clipboard.paths, clipboard.cut)
      if (clipboard.cut) setClipboard(null)
      return
    }
    if (clipboard.fromArchive) {
      const made = await job('Extracting', () => window.facet.archive.extract(clipboard.paths, path), `Extracted ${items(clipboard.paths.length)}`)
      if (made) setSelected(new Set(made))
      return
    }
    if (isTagPath(path)) return say('Paste into a folder, not a tag.', true)
    const op = transferFiles(clipboard.paths, path, clipboard.cut)
    const n = clipboard.paths.length
    const made = await run(op, `${clipboard.cut ? 'Moved' : 'Copied'} ${n === 1 ? '1 item' : `${n} items`}`)
    if (made) {
      setSelected(new Set(made))
      if (clipboard.cut) setClipboard(null)
    }
  }

  /** F5 / F6 in a split: copies or moves the selection into the folder the other pane shows. */
  const toOther = async (move: boolean): Promise<void> => {
    if (!other || !selectedEntries.length) return
    const list = selectedEntries.map((e) => e.path)
    const n = items(list.length)
    const dest = other.path
    if (dest === null || dest === THIS_PC || dest === NETWORK || dest === RECYCLE || isTagPath(dest)) return say('Open a folder in the other pane first.', true)
    if (path && dest.toLowerCase() === path.toLowerCase()) return say('Both panes show this folder.', true)
    const destName = crumbs(dest).pop()?.name ?? dest
    if (archive) {
      if (move) return say('Files in an archive can be copied, not moved. Delete them after copying.', true)
      if (other.archive) return say('Extract these files first, then add them to the other archive.', true)
      if (await job('Extracting', () => window.facet.archive.extract(list, dest), `Extracted ${n} to ${destName}`)) props.onChangedOther?.()
      return
    }
    if (other.archive) {
      if (!other.editable) return say(READ_ONLY, true)
      if (!(await job('Adding', () => window.facet.archive.add(list, dest), `Added ${n} to ${other.archive.split(/[\\/]/).pop()}`))) return
      if (move) await run(window.facet.fs.trash(list))
      props.onChangedOther?.()
      return
    }
    if (await run(transferFiles(list, dest, move), `${move ? 'Moved' : 'Copied'} ${n} to ${destName}`)) props.onChangedOther?.()
  }

  // ---------- keyboard ----------

  useModuleKeys((ev) => {
    if (images || quick !== null) return false // the image viewer and Quick Look handle their own keys
    if (viewer) {
      // The PDF viewer is open: these close it; everything else belongs to the viewer, not the file list.
      if (ev.key === 'Escape' || ev.key === 'Backspace' || (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp'))) {
        setViewer(null)
        return true
      }
      return false
    }
    if (isTyping(ev)) {
      if (ev.key === 'Escape' && document.activeElement === filterRef.current) {
        setFilter('')
        filterRef.current?.blur()
        return true
      }
      return false
    }
    const k = ev.key.toLowerCase()
    const ctrl = ev.ctrlKey || ev.metaKey
    // Split: F5 copies and F6 moves the selection to the other pane (F5 alone still refreshes, F6 alone splits).
    if (other && selectedEntries.length && !ctrl && !ev.altKey && !ev.shiftKey && (k === 'f5' || k === 'f6')) {
      void toOther(k === 'f6')
      return true
    }
    // Backspace leaves the search results (back to the folder), as Esc does.
    if (search && !ctrl && !ev.altKey && (k === 'backspace' || (k === 'escape' && !clipboard))) {
      setFilter('')
      listRef.current?.focus()
      return true
    }
    if (ev.altKey && k === 'arrowleft') go(-1)
    else if (ev.altKey && k === 'arrowright') go(1)
    else if ((ev.altKey && k === 'arrowup') || k === 'backspace') up()
    else if (ctrl && k === 'l') setEditingPath(true)
    else if (ctrl && k === 'f') filterRef.current?.focus()
    else if (ctrl && k === 'a') setSelected(new Set(shown.map((e) => e.path)))
    else if (ctrl && k === 'c') copy(false)
    else if (ctrl && k === 'x') copy(true)
    else if (ctrl && k === 'v') paste()
    else if (ctrl && k === 'z' && !ev.shiftKey && !archive) void undo()
    else if (ctrl && ev.shiftKey && k === 'n') newFolder()
    else if (ctrl && ev.shiftKey && k === 'c') window.facet.fs.copyPath(selectedEntries.map((e) => e.path))
    else if (k === 'f5' || (ctrl && k === 'r')) path !== null && load(path, true)
    else if (k === 'f2' && selectedEntries.length) renameSelection()
    else if (k === 'delete' && selectedEntries.length) {
      remove(selectedEntries.map((e) => e.path), ev.shiftKey)
    } else if (k === ' ' && !ctrl && !ev.altKey && selectedEntries.length) {
      const target = focus ?? (cursor && selected.has(cursor) ? shown.find((x) => x.path === cursor) : selectedEntries[0])
      const i = target ? (indexOf.get(target.path) ?? -1) : -1
      if (i >= 0) setQuick(i)
    } else if (k === 'enter' && selectedEntries.length) {
      if (ev.altKey && !archive) setPropsFor(selectedEntries.map((e) => e.path))
      else if (ctrl && search && focus) openLocation(focus.path)
      else selectedEntries.slice(0, 10).forEach(open)
    } else if (k === 'arrowdown') moveSelection(cols, ev)
    else if (k === 'arrowup') moveSelection(-cols, ev)
    else if (k === 'pagedown') moveSelection(cols * Math.max(1, Math.floor(viewport.height / rowH) - 1), ev)
    else if (k === 'pageup') moveSelection(-cols * Math.max(1, Math.floor(viewport.height / rowH) - 1), ev)
    else if (k === 'arrowright' && viewMode === 'grid') moveSelection(1, ev)
    else if (k === 'arrowleft' && viewMode === 'grid') moveSelection(-1, ev)
    else if (k === 'home') moveSelection(-shown.length, ev)
    else if (k === 'end') moveSelection(shown.length, ev)
    else if (k === 'escape') {
      if (menu) setMenu(null)
      else setSelected(new Set())
    } else if (k.length === 1 && !ctrl && !ev.altKey && /\S/.test(k)) {
      // Type to select: letters typed quickly add up ("rep" finds "report.pdf"); one letter again and again
      // steps through the names starting with it.
      const now = Date.now()
      const typed = now - typeAhead.current.at < 900 ? typeAhead.current.text + k : k
      typeAhead.current = { text: typed, at: now }
      const cycling = typed.length > 1 && [...typed].every((c) => c === typed[0])
      const want = cycling ? typed[0] : typed
      const cur = anchor ? indexOf.get(anchor) ?? -1 : -1
      // A longer prefix may still fit the item selected now; a new letter looks past it.
      const start = want.length > 1 ? Math.max(cur, 0) : cur + 1
      let hit = -1
      for (let n = 0; n < shown.length && hit < 0; n++) {
        const i = (start + n) % shown.length
        if (shown[i].name.toLowerCase().startsWith(want)) hit = i
      }
      if (hit < 0) return false
      const p = shown[hit].path
      setSelected(new Set([p]))
      setAnchor(p)
      setCursor(p)
      scrollToIndex(hit)
    } else return false
    return true
  }, active)

  // ---------- context menu ----------

  const onContext = (ev: React.MouseEvent, e: FileEntry | null): void => {
    ev.preventDefault()
    if (e && !selected.has(e.path)) {
      setSelected(new Set([e.path]))
      setAnchor(e.path)
    }
    if (!e) setSelected(new Set())
    setMenu({ x: ev.clientX, y: ev.clientY, target: e })
  }

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  // App commands for the palette (the active pane's, with the window's own).
  useEffect(() => {
    if (!active) return
    useStore.getState().setAppCommands([
      ...(props.extraCommands ?? []),
      { id: 'new-folder', label: 'New folder', group: 'Files', icon: FolderPlus, shortcut: 'Ctrl Shift N', run: newFolder },
      { id: 'new-file', label: 'New text file', group: 'Files', icon: FilePlus, run: newFile },
      { id: 'toggle-hidden', label: settings.filesShowHidden ? 'Hide hidden files' : 'Show hidden files', group: 'View', icon: settings.filesShowHidden ? EyeOff : Eye, run: () => update({ filesShowHidden: !settings.filesShowHidden }) },
      { id: 'view-list', label: 'Details view', group: 'View', icon: List, run: () => setView('list') },
      {
        id: 'folder-sizes',
        label: folderSizesOn ? 'Hide folder sizes' : 'Show folder sizes',
        group: 'View',
        icon: HardDrive,
        run: () => {
          localStorage.setItem(FOLDER_SIZES_KEY, folderSizesOn ? '0' : '1')
          setFolderSizesOn(!folderSizesOn)
        }
      },
      ...(path && !archive && path !== THIS_PC && path !== NETWORK && path !== RECYCLE
        ? [
            { id: 'usage', label: 'Show what takes space here', group: 'Tools', icon: LayoutDashboard, run: () => setTool({ kind: 'usage', root: path }) },
            { id: 'dups', label: 'Find duplicate files here', group: 'Tools', icon: DupIcon, run: () => setTool({ kind: 'dups', root: path }) }
          ]
        : []),
      { id: 'view-grid', label: 'Icons view', group: 'View', icon: LayoutGrid, run: () => setView('grid') },
      { id: 'preview', label: showPreview ? 'Hide preview' : 'Show preview', group: 'View', icon: PanelRight, run: () => setShowPreview((x) => !x) },
      ...(archive ? [{ id: 'extract-all', label: 'Extract this archive', group: 'Files', icon: PackageOpen, run: () => extractHere([]) }] : []),
      ...places.map((p) => ({ id: `place-${p.id}`, label: `Go to ${p.name}`, group: 'Places', icon: PLACE_ICON[p.kind], run: () => navigate(p.path) }))
    ])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [places, path, archive, settings.filesShowHidden, showPreview, active, props.extraCommands, folderSizesOn, search])

  // ---------- render ----------

  const drives = places.filter((p) => p.kind === 'drive')
  const hiddenCount = entries.length - entries.filter((e) => !e.hidden).length

  // Zyvera without an archive: open one, or make one.
  if (zyvera && !zyveraRoot) {
    const openArchive = (p: string): void => {
      zyveraRootRef.current = p
      setZyveraRoot(p)
      navigate(p)
    }
    const pickItems = async (folders: boolean): Promise<void> => {
      const picked = await window.facet.fs.pick({ folders, multi: true })
      const stats = (await Promise.all(picked.map((p) => window.facet.fs.stat(p)))).filter((s): s is FileStat => !!s)
      setCompressItems(
        stats.map((s) => ({ name: s.name, path: s.path, isDir: s.isDir, size: s.isDir ? 0 : s.size, modified: s.modified, created: s.created, ext: s.isDir ? '' : (s.name.split('.').pop() ?? '').toLowerCase(), hidden: false, isLink: false }))
      )
    }
    return (
      <>
        <TitleBar />
        <TextFieldMenus />
        <ClashHost />
        <main
          className="content files zyvera-start"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const dropped = [...e.dataTransfer.files].map((f) => window.facet.fs.pathForFile(f)).filter(Boolean)
            if (dropped.length === 1 && isArchiveName(dropped[0])) return openArchive(dropped[0])
            void Promise.all(dropped.map((p) => window.facet.fs.stat(p))).then((stats) =>
              setCompressItems(
                stats
                  .filter((s): s is FileStat => !!s)
                  .map((s) => ({ name: s.name, path: s.path, isDir: s.isDir, size: s.isDir ? 0 : s.size, modified: s.modified, created: s.created, ext: '', hidden: false, isLink: false }))
              )
            )
          }}
        >
          <div className="app-welcome">
            <AppIcon app="archiver" size={72} tile />
            <h1>{APPS.archiver.name}</h1>
            <p className="setting-hint">{APPS.archiver.tagline}. Drop an archive here to open it, or files to pack them.</p>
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
              <button className="btn" onClick={() => pickItems(false)}>
                <FilePlus size={15} /> Pack files…
              </button>
              <button className="btn" onClick={() => pickItems(true)}>
                <FolderPlus size={15} /> Pack a folder…
              </button>
            </div>
            {notice?.error && <p className="field-error">{notice.text}</p>}
          </div>
          <JobsCenter jobs={jobs} open pill={false} onOpenChange={setJobsOpen} onDismiss={dismissJob} />
          {compressItems && compressItems.length > 0 && (
            <CompressDialog
              items={compressItems}
              dir={parentOf(compressItems[0].path)}
              onCancel={() => setCompressItems(null)}
              onCreate={async (opts) => {
                const list = compressItems
                setCompressItems(null)
                const made = await job('Compressing', () => window.facet.archive.create(list.map((e) => e.path), opts))
                if (made?.[0]) openArchive(made[0])
              }}
            />
          )}
        </main>
      </>
    )
  }

  const body = (
    <>


        <section className="files-main">
          <div className="files-toolbar">
            <button className="icon-btn" onClick={() => go(-1)} disabled={history.i <= 0} aria-label="Back (Alt+Left)" title="Back (Alt+Left)">
              <ArrowLeft size={16} />
            </button>
            <button className="icon-btn" onClick={() => go(1)} disabled={history.i >= history.stack.length - 1} aria-label="Forward (Alt+Right)" title="Forward (Alt+Right)">
              <ArrowRight size={16} />
            </button>
            <button className="icon-btn" onClick={up} disabled={!path} aria-label="Up (Alt+Up)" title="Up (Alt+Up)">
              <ArrowUp size={16} />
            </button>
            <button className="icon-btn" onClick={() => path !== null && load(path, true)} aria-label="Refresh (F5)" title="Refresh (F5)">
              <RotateCw size={15} className={loading ? 'spin' : ''} />
            </button>

            <PathBar path={path ?? ''} places={places} showHidden={settings.filesShowHidden} editing={editingPath} setEditing={setEditingPath} onGo={navigate} onError={(m) => say(m, true)} />

            <label className="files-search">
              <Search size={14} />
              <input
                ref={filterRef}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onFocus={() => deep && !archive && searchRoots.length && window.facet.search.warm(searchRoots)}
                onKeyDown={(e) => {
                  // Enter: to the results, first one selected.
                  if (e.key === 'Enter' && shown.length) {
                    e.preventDefault()
                    setSelected(new Set([shown[0].path]))
                    setAnchor(shown[0].path)
                    setCursor(shown[0].path)
                    scrollToIndex(0)
                    listRef.current?.focus()
                  }
                }}
                placeholder={
                  contents && canSearchContents
                    ? `Search inside files in ${path?.split(/[\\/]/).filter(Boolean).pop() ?? ''}`
                    : archive || !deep || !searchRoots.length
                      ? 'Filter'
                      : path === THIS_PC
                        ? 'Search This PC'
                        : `Search ${path?.split(/[\\/]/).filter(Boolean).pop() ?? ''}`
                }
                aria-label={contents ? 'Search the text inside files in this folder and its subfolders (Ctrl+F)' : archive || !deep ? 'Filter this folder (Ctrl+F)' : 'Search names in this folder and every folder in it (Ctrl+F)'}
                spellCheck={false}
              />
              {filter && (
                <button className="icon-btn" onClick={() => setFilter('')} aria-label="Clear search">
                  <X size={12} />
                </button>
              )}
              <button
                className={`icon-btn search-scope${contents && canSearchContents ? ' on' : ''}`}
                disabled={!canSearchContents}
                aria-pressed={contents && canSearchContents}
                onClick={() => {
                  setContents((c) => !c)
                  filterRef.current?.focus()
                }}
                aria-label="Search inside files"
                title={!canSearchContents ? 'Open a folder to search inside its files' : contents ? 'Searching the text inside files (text, code, Word, Excel, PowerPoint). Click to search names.' : 'Search the text inside files instead of their names'}
              >
                <FileSearch size={13} />
              </button>
              <button
                className={`icon-btn search-scope${deep && !archive && !contents ? ' on' : ''}`}
                disabled={!!archive || contents}
                aria-pressed={deep && !archive}
                onClick={() => {
                  localStorage.setItem('facet.vexa.searchDeep', deep ? '0' : '1')
                  setDeep(!deep)
                }}
                aria-label="Search subfolders too"
                title={archive ? 'Archives can only be filtered, folder by folder' : deep ? 'Searching every folder in here too. Click to filter this folder only.' : 'Filtering this folder only. Click to search every folder in it too.'}
              >
                <FolderTree size={13} />
              </button>
              {filter.trim() && path && !archive && searchRoots.length > 0 && (
                <button
                  className="icon-btn search-scope"
                  onClick={() => {
                    const folder = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
                    saveSearch({ name: `${filter.trim()} in ${folder}`, root: path, query: filter.trim(), content: contents && canSearchContents, refine })
                    say('Saved to the sidebar')
                  }}
                  aria-label="Save this search"
                  title="Save this search to the sidebar"
                >
                  <BookmarkPlus size={13} />
                </button>
              )}
            </label>
            <RefineButton value={refine} onChange={setRefine} />
          </div>

          <div className="files-actions">
            {archive ? (
              <>
                <button className="tool-btn labeled" onClick={() => extractHere([])} disabled={!!progress} title={`Extract everything into a new folder next to ${archive.split(/[\\/]/).pop()}`}>
                  <PackageOpen size={16} /> Extract all
                </button>
                <button className="tool-btn labeled" onClick={() => extractTo(selectedEntries)} disabled={!selectedEntries.length || !!progress} title="Extract the selection to a folder you choose">
                  <FolderOpen size={16} /> Extract to…
                </button>
                <span className="toolbar-sep" />
                {editable && (
                  <>
                    <button
                      className="tool-btn labeled"
                      disabled={!!progress}
                      onClick={async () => addToArchive(await window.facet.fs.pick({ multi: true }))}
                      title="Add files from your PC to this folder of the archive (or paste, or drop files here)"
                    >
                      <FilePlus size={16} /> Add files…
                    </button>
                    <button className="tool-btn" onClick={newFolder} disabled={!!progress} aria-label="New folder (Ctrl+Shift+N)" title="New folder (Ctrl+Shift+N)">
                      <FolderPlus size={16} />
                    </button>
                  </>
                )}
                <button className="tool-btn" onClick={() => copy(false)} disabled={!selectedEntries.length} aria-label="Copy (Ctrl+C), then paste in a folder to extract" title="Copy (Ctrl+C), then paste in a folder to extract">
                  <Copy size={16} />
                </button>
                {editable && (
                  <>
                    <button className="tool-btn" onClick={paste} disabled={!clipboard || !!progress} aria-label="Paste into the archive (Ctrl+V)" title="Paste into the archive (Ctrl+V)">
                      <ClipboardPaste size={16} />
                    </button>
                    <button className="tool-btn" onClick={() => startRename(focus)} disabled={!focus || !!progress} aria-label="Rename (F2)" title="Rename (F2)">
                      <Pencil size={16} />
                    </button>
                    <button className="tool-btn" onClick={(e) => remove(selectedEntries.map((x) => x.path), e.shiftKey)} disabled={!selectedEntries.length || !!progress} aria-label="Delete from the archive (Delete)" title="Delete from the archive (Delete)">
                      <Trash2 size={16} />
                    </button>
                  </>
                )}
                <button className="tool-btn" onClick={() => testArchive(archive)} disabled={!!progress} aria-label="Test the archive for damage" title="Test the archive for damage">
                  <ShieldCheck size={16} />
                </button>
                {!zyvera && (
                  <button className="tool-btn labeled" onClick={() => window.facet.openApp('archiver', [archive])} title={`Open ${archive.split(/[\\/]/).pop()} in ${APPS.archiver.name}`}>
                    <AppIcon app="archiver" size={15} /> Open in {APPS.archiver.short}
                  </button>
                )}
                {!editable && (
                  <span className="archive-badge" title="Vexa can open, copy out and extract these files. It can change ZIP, 7z, TAR and WIM archives only.">
                    <FileArchive size={13} /> Read-only archive
                  </span>
                )}
              </>
            ) : (
              <>
                <button className="tool-btn labeled" onClick={newFolder} disabled={!path || isTagPath(path)} title="New folder (Ctrl+Shift+N)">
                  <FolderPlus size={16} /> New folder
                </button>
                <button className="tool-btn labeled" onClick={newFile} disabled={!path || isTagPath(path)} title="New text file">
                  <FilePlus size={16} /> New file
                </button>
                <span className="toolbar-sep" />
                <button className="tool-btn" onClick={() => copy(true)} disabled={!selectedEntries.length} aria-label="Cut (Ctrl+X)" title="Cut (Ctrl+X)">
                  <Scissors size={16} />
                </button>
                <button className="tool-btn" onClick={() => copy(false)} disabled={!selectedEntries.length} aria-label="Copy (Ctrl+C)" title="Copy (Ctrl+C)">
                  <Copy size={16} />
                </button>
                <button className="tool-btn" onClick={paste} disabled={!clipboard || !path || isTagPath(path)} aria-label="Paste (Ctrl+V)" title="Paste (Ctrl+V)">
                  <ClipboardPaste size={16} />
                </button>
                <button className="tool-btn" onClick={renameSelection} disabled={!selectedEntries.length} aria-label="Rename (F2)" title="Rename (F2) · several items: rename them by rules">
                  <Pencil size={16} />
                </button>
                <button className="tool-btn" onClick={(e) => remove(selectedEntries.map((x) => x.path), e.shiftKey)} disabled={!selectedEntries.length} aria-label="Move to Recycle Bin (Delete)" title="Move to Recycle Bin (Delete) · Shift-click to delete permanently">
                  <Trash2 size={16} />
                </button>
                <button className="tool-btn" onClick={() => setCompressItems(selectedEntries)} disabled={!selectedEntries.length || !!progress} aria-label="Add to archive (ZIP, 7z, TAR…)" title="Add to archive (ZIP, 7z, TAR…)">
                  <FileArchive size={16} />
                </button>
                <span className="toolbar-sep" />
                <div className="split-btn">
                  <button className="tool-btn" onClick={() => void undo()} disabled={!undoLabels.length} aria-label="Undo (Ctrl+Z)" title={undoLabels.length ? `Undo ${undoLabels[0]} (Ctrl+Z)` : 'Nothing to undo'}>
                    <Undo2 size={16} />
                  </button>
                  <button
                    className="tool-btn narrow"
                    disabled={!undoLabels.length}
                    aria-label="Undo history"
                    title="Undo history"
                    onClick={(ev) => {
                      const r = ev.currentTarget.getBoundingClientRect()
                      setBarMenu({ x: r.left, y: r.bottom + 4, label: 'Undo history', entries: undoLabels.slice(0, 20).map((l, i) => ({ label: i ? `Undo back to “${l}” (${i + 1} steps)` : `Undo ${l}`, icon: Undo2, run: () => void undo(i + 1) })) })
                    }}
                  >
                    <ChevronDown size={12} />
                  </button>
                </div>
              </>
            )}
            {barMenu && <Menu x={barMenu.x} y={barMenu.y} label={barMenu.label} entries={barMenu.entries} onClose={() => setBarMenu(null)} />}
            {other && (
              <>
                <span className="toolbar-sep" />
                <button className="tool-btn labeled" onClick={() => void toOther(false)} disabled={!selectedEntries.length} title="Copy the selection to the other pane (F5)">
                  <Copy size={15} /> {props.side === 0 ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
                </button>
                {!archive && (
                  <button className="tool-btn labeled" onClick={() => void toOther(true)} disabled={!selectedEntries.length} title="Move the selection to the other pane (F6)">
                    <Scissors size={15} /> {props.side === 0 ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
                  </button>
                )}
              </>
            )}
            <span className="spacer" />
            <button className={`tool-btn${settings.filesShowHidden ? ' pressed' : ''}`} onClick={() => update({ filesShowHidden: !settings.filesShowHidden })} aria-label="Show hidden files" title="Show hidden files" aria-pressed={settings.filesShowHidden}>
              {settings.filesShowHidden ? <Eye size={16} /> : <EyeOff size={16} />}
            </button>
            <div className="segmented small" role="radiogroup" aria-label="View">
              <button role="radio" aria-checked={listView} className={listView ? 'on' : ''} onClick={() => setView('list')} aria-label="Details" title="Details">
                <List size={15} />
              </button>
              <button role="radio" aria-checked={!listView && !gallery} className={!listView && !gallery ? 'on' : ''} onClick={() => setView('grid')} aria-label="Icons" title="Icons">
                <LayoutGrid size={15} />
              </button>
              <button role="radio" aria-checked={gallery} className={gallery ? 'on' : ''} onClick={() => setView('gallery')} aria-label="Gallery" title="Gallery: big pictures">
                <GalleryIcon size={15} />
              </button>
            </div>
            <button className={`tool-btn${showPreview ? ' pressed' : ''}`} onClick={() => setShowPreview((x) => !x)} aria-label="Preview pane" title="Preview pane" aria-pressed={showPreview}>
              <PanelRight size={16} />
            </button>
            {props.onToggleSplit && (
              <button className={`tool-btn${split ? ' pressed' : ''}`} onClick={props.onToggleSplit} aria-pressed={split} aria-label={split ? 'Close the second pane (F6)' : 'Two panes (F6)'} title={split ? 'Close the second pane (F6)' : 'Two panes side by side (F6)'}>
                <Columns2 size={16} />
              </button>
            )}
          </div>
          {selectedEntries.length >= 2 && !search && !archive && (
            <div className="sel-bar" role="toolbar" aria-label="Selection">
              <span className="sel-count">{selectedEntries.length.toLocaleString()} selected</span>
              <span className="toolbar-sep" />
              <button
                className="tool-btn labeled"
                onClick={(ev) => {
                  const r = ev.currentTarget.getBoundingClientRect()
                  const paths = selectedEntries.map((x) => x.path)
                  setBarMenu({ x: r.left, y: r.bottom + 4, label: 'Tag', entries: [...TAGS.map((t) => ({ label: t.name, icon: tagDot(t.color), run: () => setTag(paths, t.id) })), null, { label: 'No tag', icon: X, run: () => setTag(paths, null) }] })
                }}
              >
                <Tag size={15} /> Tag
              </button>
              <button className="tool-btn labeled" onClick={() => setCompressItems(selectedEntries)} disabled={!!progress}>
                <FileArchive size={15} /> Zip
              </button>
              <button className="tool-btn labeled" onClick={(ev) => sendTo(ev, true)}>
                <FolderInput size={15} /> Move to…
              </button>
              <button className="tool-btn labeled" onClick={(ev) => sendTo(ev, false)}>
                <Copy size={15} /> Copy to…
              </button>
              <span className="spacer" />
              <button className="tool-btn" onClick={() => setSelected(new Set())} aria-label="Clear the selection" title="Clear the selection (Esc)">
                <X size={15} />
              </button>
            </div>
          )}

          {isHome && !search && !filter && (
            <HomeStrip
              skip={places.map((p) => p.path)}
              thumb={(p, fallback) => <Thumb path={p} fallback={fallback} />}
              onOpenFile={(p) => void window.facet.fs.stat(p).then((st) => st && open({ name: st.name, path: st.path, isDir: false, size: st.size, modified: st.modified, created: st.created, ext: (st.name.split('.').pop() ?? '').toLowerCase(), hidden: false, isLink: false }))}
              onOpenFolder={(p) => navigate(p)}
              onMenu={(ev, p, isDir) => {
                ev.preventDefault()
                setHomeMenu({
                  x: ev.clientX,
                  y: ev.clientY,
                  entries: isDir
                    ? [
                        { label: 'Open', icon: FolderOpen, run: () => navigate(p) },
                        ...(props.onOpenTab ? [{ label: 'Open in new tab', icon: Plus, run: () => props.onOpenTab!(p) }] : []),
                        { label: 'Copy path', icon: Link, run: () => void navigator.clipboard.writeText(p) },
                        null,
                        { label: 'Remove from frequent folders', icon: X, run: () => forgetVisit(p) }
                      ]
                    : [
                        { label: 'Open', icon: FolderOpen, run: () => void window.facet.fs.open(p) },
                        { label: 'Open file location', icon: FolderSearch, run: () => openLocation(p) },
                        { label: 'Copy path', icon: Link, run: () => void navigator.clipboard.writeText(p) }
                      ]
                })
              }}
            />
          )}
          {homeMenu && <Menu x={homeMenu.x} y={homeMenu.y} label="Recent" entries={homeMenu.entries} onClose={() => setHomeMenu(null)} />}
          <div className="files-body">
            <div
              ref={listRef}
              className={`files-list ${listView ? 'list' : gallery ? 'grid gallery' : 'grid'}${search ? ' searching' : ''}${showGit ? ' with-git' : ''}`}
              tabIndex={0}
              onContextMenu={(e) => e.target === e.currentTarget && path && onContext(e, null)}
              onMouseDown={(e) => e.target === e.currentTarget && setSelected(new Set())}
              onDragOver={(e) => {
                if (!canDrop(e.dataTransfer)) return
                const at = dropAt(e)
                if (!at) return
                const files = e.dataTransfer.types.includes('Files')
                if (archive && !files) return
                e.preventDefault()
                if (archive) {
                  e.dataTransfer.dropEffect = effectFor(e.dataTransfer, 'copy')
                  return
                }
                const mode = files ? dropMode(dragSources, at.dest, e) : 'copy'
                e.dataTransfer.dropEffect = effectFor(e.dataTransfer, mode)
                const text = files ? `${mode ? DROP_VERB[mode] : 'Drop in'} ${at.name}` : `Save in ${at.name}`
                const { clientX: x, clientY: y } = e
                setDrop((d) => (d && d.dest === at.dest && d.text === text && Math.abs(d.x - x) < 3 && Math.abs(d.y - y) < 3 ? d : { dest: at.dest, x, y, text }))
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
              }}
              onDrop={async (e) => {
                e.preventDefault()
                setDrop(null)
                const at = dropAt(e)
                const own = !!dragSources
                const dropped = droppedPaths(e.dataTransfer)
                dragSources = null
                if (!at) return
                if (!dropped.length) {
                  const job = archive ? null : dropText(e.dataTransfer, at.dest)
                  if (job) await run(job, `Saved ${at.dest === path ? 'here' : `in ${at.name}`}`)
                  return
                }
                if (archive) return addToArchive(dropped)
                const mode = dropModeFor(e, dropped, at.dest, own)
                const n = droppable(dropped, at.dest, mode).length
                const job = dropFiles(dropped, at.dest, mode)
                if (!job) return
                const what = n === 1 ? '1 item' : `${n.toLocaleString()} items`
                const where = at.dest === path ? 'here' : `to ${at.name}`
                await run(job, mode === 'link' ? `Created ${n === 1 ? 'a shortcut' : `${n} shortcuts`} ${at.dest === path ? 'here' : `in ${at.name}`}` : `${mode === 'move' ? 'Moved' : 'Copied'} ${what} ${where}`)
              }}
            >
              {path === NETWORK && !search ? (
                <NetworkPage onOpen={(p) => navigate(p)} say={say} onDrivesChanged={() => void refreshPlaces()} />
              ) : path === RECYCLE ? (
                <RecycleBinPage filter={filter} say={say} onOpenFolder={(p) => navigate(p)} />
              ) : path === THIS_PC && !search ? (
                <div className="drives">
                  {drives.map((d) => (
                    <button
                      key={d.id}
                      className="drive-card"
                      onDoubleClick={() => navigate(d.path)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && e.altKey) setPropsFor([d.path])
                        else if (e.key === 'Enter') navigate(d.path)
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        setDriveMenu({ x: e.clientX, y: e.clientY, place: d })
                      }}
                    >
                      <HardDrive size={30} />
                      <span className="drive-text">
                        <span className="setting-label">{d.name}</span>
                        {d.total ? (
                          <>
                            <span className="meter">
                              <span style={{ width: `${((d.total - (d.free ?? 0)) / d.total) * 100}%` }} className={(d.free ?? 0) / d.total < 0.1 ? 'low' : ''} />
                            </span>
                            <span className="setting-hint">
                              {formatSize(d.free ?? 0)} free of {formatSize(d.total)}
                            </span>
                          </>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <>
                  {listView && (
                    <div className="list-head" role="row" ref={headRef}>
                      {(
                        (search?.content
                          ? [
                              ['name', 'Name'],
                              ['folder', 'Match'],
                              ['modified', 'Date modified'],
                              ['size', 'Size']
                            ]
                          : search
                          ? [
                              ['name', 'Name'],
                              ['folder', 'Folder'],
                              ['modified', 'Date modified'],
                              ['size', 'Size']
                            ]
                          : [
                              ['name', 'Name'],
                              ['modified', 'Date modified'],
                              ['type', 'Type'],
                              ['size', 'Size']
                            ]) as [SortKey, string][]
                      ).map(([key, label]) => (
                        <button key={key} className={`col col-${key}${sorted && sort.key === key ? ' sorted' : ''}`} onClick={() => setSortKey(key)} title={sorted ? undefined : 'Best matches first. Click to sort by this column.'}>
                          {label}
                          {sorted && sort.key === key && (sort.asc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                        </button>
                      ))}
                      {showGit && (
                        <span className="col col-git" title={git.branch ? `Branch ${git.branch}` : 'Git'}>
                          <GitBranch size={12} /> {git.branch || 'Git'}
                        </span>
                      )}
                    </div>
                  )}
                  {firstRow > 0 && <div className="virtual-pad" style={{ height: firstRow * rowH - (listView ? 0 : GRID_GAP) }} aria-hidden />}
                  {visible.map((e) => (
                    <Item
                      key={e.path}
                      entry={e}
                      list={listView}
                      gallery={gallery}
                      tint={e.isDir ? folderColors[e.path.toLowerCase()] : undefined}
                      selected={selected.has(e.path)}
                      cut={cutPaths.has(e.path)}
                      location={search ? locationOf(e.path, search.roots) : undefined}
                      match={search?.matches?.[e.path]}
                      matchLength={search?.query.length ?? 0}
                      renaming={renaming === e.path}
                      onMouseDown={(ev) => {
                        if (ev.button === 0) armSlowClick(e, ev)
                        if (ev.button === 0) select(e, ev)
                        else if (ev.button === 1 && e.isDir && props.onOpenTab) {
                          ev.preventDefault()
                          props.onOpenTab(e.path)
                        }
                      }}
                      onOpen={() => {
                        cancelSlowClick()
                        open(e)
                      }}
                      onContext={(ev) => onContext(ev, e)}
                      onRename={(name) => rename(e, name)}
                      dropTarget={drop?.dest === e.path}
                      dirSize={e.isDir ? dirSizes[e.path] : undefined}
                      tag={tagOf(e.path)}
                      sysIcon={sysIcons[e.path]}
                      git={showGit ? gitOf(e.path) : undefined}
                      gitColumn={showGit}
                      onDragStart={(ev) => {
                        cancelSlowClick()
                        ev.preventDefault()
                        // Windows needs real files at the moment a drag starts; archive items aren't extracted yet.
                        if (archive) return say('To take files out of an archive, use Copy and Paste or Extract.')
                        const paths = selected.has(e.path) ? selectedEntries.map((x) => x.path) : [e.path]
                        dragSources = paths
                        window.facet.fs.startDrag(paths)
                      }}
                    />
                  ))}
                  {lastRow < totalRows && <div className="virtual-pad" style={{ height: (totalRows - lastRow) * rowH - (listView ? 0 : GRID_GAP) }} aria-hidden />}
                  {search
                    ? shown.length === 0 && (
                        <div className="files-empty">
                          {search.error
                            ? search.error
                            : !search.done
                              ? 'Searching…'
                              : refined && search.hits.length
                                ? 'None of the results match the Refine filters.'
                                : search.content
                                  ? `No file in here contains “${search.query}”. Vexa reads text, code, Word, Excel and PowerPoint files.`
                                  : `Nothing in here is called “${search.query}”.${settings.filesShowHidden ? '' : ' Hidden items are left out.'}`}
                        </div>
                      )
                    : !loading &&
                      !error &&
                      shown.length === 0 && (
                        <div className="files-empty">
                          {contents && filter.trim().length === 1
                            ? 'Type at least two letters to search inside files.'
                            : refined && entries.length
                              ? 'Nothing here matches the Refine filters.'
                              : filter && !contents
                                ? `Nothing here matches “${filter}”.`
                                : hiddenCount && !settings.filesShowHidden
                                  ? `This folder only has hidden items (${hiddenCount}).`
                                  : 'This folder is empty.'}
                        </div>
                      )}
                  {error && !search && <div className="files-empty error">{error}</div>}
                </>
              )}
            </div>

            {showPreview && ((path !== THIS_PC && path !== NETWORK && path !== RECYCLE) || search) && (
              <Preview
                entry={focus}
                inArchive={!!archive}
                count={selectedEntries.length}
                total={selectedEntries.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0)}
                onOpen={open}
                onQuickLook={focus ? () => setQuick(indexOf.get(focus.path) ?? null) : undefined}
                onExtract={focus && !focus.isDir && isArchiveName(focus.name) && !archive ? () => extractHere([focus]) : undefined}
              />
            )}
          </div>

          <footer className="files-status">
            <span>
              {search ? searchStatus(search) : path === THIS_PC ? `${drives.length} drives` : path === NETWORK ? 'Network' : path === RECYCLE ? 'Recycle Bin' : `${shown.length} item${shown.length === 1 ? '' : 's'}`}
              {selectedEntries.length > 0 && ` · ${selectedEntries.length} selected`}
              {selectedEntries.some((e) => !e.isDir) && ` · ${formatSize(selectedEntries.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0))}`}
            </span>
            {refined && (
              <span className="refine-status">
                Refined: {refineSummary(refine)}
                <button className="link-btn" onClick={() => setRefine(NO_REFINEMENT)}>
                  Clear
                </button>
              </span>
            )}
            {notice && <span className={`files-notice${notice.error ? ' error' : ''}`}>{notice.text}</span>}
            {/* Archive work that isn't in the panel (listing a big archive): a small meter here. */}
            {progress && !jobs.some((j) => j.kind === 'archive' && (j.state === 'running' || j.state === 'paused')) && (
              <span className="files-progress" role="status">
                {progress.label}…{progress.percent >= 0 && ` ${progress.percent}%`}
                <span className={`meter${progress.percent < 0 ? ' busy' : ''}`}>
                  <span style={{ width: progress.percent < 0 ? undefined : `${progress.percent}%` }} />
                </span>
                <button className="link-btn" onClick={() => window.facet.archive.cancel()}>
                  Cancel
                </button>
              </span>
            )}
            {props.showJobs && <JobsCenter jobs={jobs} open={jobsOpen} onOpenChange={setJobsOpen} onDismiss={dismissJob} />}
          </footer>

          {iconFor && (
            <ChangeIconDialog
              path={iconFor}
              onClose={() => setIconFor(null)}
              onDone={(m, err) => {
                const p = iconFor
                setIconFor(null)
                say(m, err)
                if (!err)
                  setSysIcons((s) => {
                    const next = { ...s }
                    delete next[p]
                    return next
                  })
              }}
            />
          )}
          {batch && (
            <BatchRename
              items={batch}
              others={entries.filter((e) => !batch.some((b) => b.path === e.path)).map((e) => e.name)}
              onClose={() => setBatch(null)}
              onDone={(pairs, errors) => {
                setBatch(null)
                record.moved(pairs, 'Rename')
                if (errors.length) say(`${errors.length} couldn't be renamed (in use?): ${errors.slice(0, 3).join(', ')}`, true)
                else say(`Renamed ${pairs.length === 1 ? '1 item' : `${pairs.length} items`}`)
                setSelected(new Set(pairs.map((p) => p[1])))
                if (path) load(path, true)
              }}
            />
          )}
          <ToolOverlay tool={tool} onClose={() => setTool(null)} onOpen={(p) => navigate(p)} say={say} />

          {images && (
            <ImageViewer
              images={images.list}
              index={images.index}
              inArchive={!!archive}
              resolve={realPath}
              onIndex={(i) => {
                setImages((v) => v && { ...v, index: i })
                const p = images.list[i]?.path
                if (p) {
                  setSelected(new Set([p]))
                  setAnchor(p)
                }
              }}
              onClose={() => {
                setImages(null)
                const p = images.list[images.index]?.path
                listRef.current?.focus()
                if (p) scrollToPath(p)
              }}
              onOpenDefault={(e) => openDefault([e])}
              onPopOut={async (e) => {
                const p = await realPath(e)
                if (p) window.facet.openApp('images', [p])
              }}
              onDelete={
                archive
                  ? undefined
                  : async (e, permanently) => {
                      const r = await (permanently ? window.facet.fs.deleteForever([e.path]) : window.facet.fs.trash([e.path]))
                      if (!r.ok) return say(r.error, true)
                      say(permanently ? `Deleted ${e.name}` : `Moved ${e.name} to the Recycle Bin`)
                      refreshSearch()
                      setImages((v) => {
                        if (!v) return v
                        const list = v.list.filter((x) => x.path !== e.path)
                        return list.length ? { list, index: Math.min(v.index, list.length - 1) } : null
                      })
                    }
              }
            />
          )}

          {quick !== null && shown[quick] && (
            <QuickLook
              entries={shown}
              index={quick}
              resolve={realPath}
              onIndex={(i) => {
                setQuick(i)
                const p = shown[i]?.path
                if (p) {
                  setSelected(new Set([p]))
                  setAnchor(p)
                  setCursor(p)
                  scrollToIndex(i)
                }
              }}
              onClose={() => {
                setQuick(null)
                listRef.current?.focus()
              }}
              onOpen={(e) => {
                setQuick(null)
                void open(e)
              }}
            />
          )}

          {viewer && (
            <PdfViewer
              name={viewer.entry.name}
              path={viewer.path}
              onClose={() => {
                setViewer(null)
                listRef.current?.focus()
              }}
              onAuralis={() => window.facet.openApp('browser', [viewer.path])}
              onDocura={() => window.facet.openApp('pdf', [viewer.path])}
              onDefault={async () => {
                const err = await window.facet.fs.open(viewer.path)
                if (err) say(err, true)
              }}
            />
          )}
        </section>

        {menu && (
          <ContextMenu
            menu={menu}
            count={selectedEntries.length}
            canPaste={!!clipboard}
            archive={archive}
            editable={editable}
            hasArchives={selectedEntries.some((e) => !e.isDir && isArchiveName(e.name))}
            searching={!!search}
            tabs={!!props.onOpenTab}
            split={!!other}
            hasFiles={selectedEntries.some((e) => !e.isDir)}
            undoLabel={lastUndo()?.label}
            tagging={{
              current: menu.target ? tagOf(menu.target.path) : undefined,
              set: (t) => setTag(selectedEntries.map((e) => e.path), t),
              star: menu.target?.isDir && selectedEntries.length === 1 && !archive ? { on: isStarred(menu.target.path), toggle: () => toggleStar(menu.target!.path) } : undefined
            }}
            coloring={
              !archive && selectedEntries.length > 0 && selectedEntries.every((e) => e.isDir)
                ? { current: menu.target ? folderColors[menu.target.path.toLowerCase()] : undefined, set: (c) => setFolderColor(selectedEntries.map((e) => e.path), c) }
                : undefined
            }
            onClose={() => setMenu(null)}
            actions={{
              open: () => selectedEntries.slice(0, 10).forEach(open),
              openNewTab: () => menu.target && props.onOpenTab?.(menu.target.path),
              openOtherPane: () => menu.target && props.onOpenOther?.(menu.target.path),
              copyOther: () => void toOther(false),
              moveOther: () => void toOther(true),
              openPlayer: () => window.facet.openApp('player', selectedEntries.filter((e) => isMedia(e.path, e.size)).map((e) => e.path)),
              openNewWindow: () => menu.target && window.facet.openApp('files', [menu.target.path]),
              openEditor: () => menu.target && window.facet.openApp('editor', menu.target.isDir ? [menu.target.path] : selectedEntries.filter((e) => !e.isDir).map((e) => e.path)),
              openDefault: () => openDefault(selectedEntries),
              openWith: () => menu.target && window.facet.fs.openWith(menu.target.path),
              openLumora: async () => {
                const real: string[] = []
                for (const e of selectedEntries.filter((x) => kindOf(x) === 'image').slice(0, 1)) {
                  const p = await realPath(e)
                  if (p) real.push(p)
                }
                if (real.length) window.facet.openApp('images', real)
              },
              openDocura: async () => {
                for (const e of selectedEntries.filter((x) => kindOf(x) === 'pdf').slice(0, 10)) {
                  const p = await realPath(e)
                  if (p) window.facet.openApp('pdf', [p])
                }
              },
              openZyvera: () => selectedEntries.filter((x) => !x.isDir && isArchiveName(x.name)).slice(0, 10).forEach((x) => window.facet.openApp('archiver', [x.path])),
              share: () => share(selectedEntries),
              shortcut: () => void makeShortcuts(selectedEntries),
              properties: () => path && setPropsFor(menu.target ? selectedEntries.map((e) => e.path) : [path]),
              openLocation: () => menu.target && openLocation(menu.target.path),
              undo: () => void undo(),
              changeIcon: () => menu.target && setIconFor(menu.target.path),
              usage: () => (menu.target ? setTool({ kind: 'usage', root: menu.target.path }) : path && setTool({ kind: 'usage', root: path })),
              terminal: () => {
                const dir = menu.target?.path ?? path
                if (dir) void window.facet.vexa.terminal(dir).then((r) => !r.ok && say(r.error, true))
              },
              compare: () => {
                const root = menu.target?.path ?? path
                if (!root) return
                const there = props.other?.path
                if (there && !props.other?.archive && there.toLowerCase() !== root.toLowerCase() && /^[a-z]:\\|^\\\\/i.test(there)) return setTool({ kind: 'compare', root, other: there })
                void window.facet.fs.pick({ folders: true }).then(([d]) => d && setTool({ kind: 'compare', root, other: d }))
              },
              duplicates: () => (menu.target ? setTool({ kind: 'dups', root: menu.target.path }) : path && setTool({ kind: 'dups', root: path })),
              cut: () => copy(true),
              copy: () => copy(false),
              paste,
              copyPath: () => window.facet.fs.copyPath(menu.target ? selectedEntries.map((e) => e.path) : [path ?? '']),
              rename: renameSelection,
              trash: (how) => remove(selectedEntries.map((e) => e.path), how?.shift),
              newFolder,
              newFile,
              refresh: () => path !== null && load(path, true),
              extractHere: () => extractHere(selectedEntries),
              extractTo: () => extractTo(selectedEntries),
              compress: () => compress(selectedEntries),
              addToArchive: () => setCompressItems(selectedEntries),
              test: () => testArchive(archive ?? menu.target?.path ?? ''),
              addFiles: async () => addToArchive(await window.facet.fs.pick({ multi: true })),
              openAuralis: async () => {
                const pdfs = selectedEntries.filter((e) => kindOf(e) === 'pdf').slice(0, 10)
                const real: string[] = []
                for (const e of pdfs) {
                  const p = await realPath(e)
                  if (p) real.push(p)
                }
                if (real.length) window.facet.openApp('browser', real)
              }
            }}
          />
        )}

        {compressItems && path && (
          <CompressDialog items={compressItems} dir={path} onCancel={() => setCompressItems(null)} onCreate={(opts) => compress(compressItems, opts)} />
        )}

        {pwAsk && (
          <PasswordDialog
            name={pwAsk.archive.split(/[\\/]/).pop() ?? pwAsk.archive}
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
          <div className="modal-backdrop" onClick={() => setConfirmRemove(null)}>
            <EscapeCloses onClose={() => setConfirmRemove(null)} />
            <div className="modal" role="alertdialog" aria-label="Delete from the archive" onClick={(e) => e.stopPropagation()}>
              <h3>Delete {confirmRemove.length === 1 ? `“${confirmRemove[0].split(/[\\/]/).pop()}”` : `${confirmRemove.length} items`} from the archive?</h3>
              <p className="setting-hint">Archives have no Recycle Bin: this can't be undone.</p>
              <div className="modal-actions">
                <button className="btn" onClick={() => setConfirmRemove(null)}>
                  Cancel
                </button>
                <button className="btn danger" autoFocus onClick={() => removeFromArchive(confirmRemove)}>
                  Delete
                </button>
              </div>
            </div>
          </div>
        )}

        <DropHint hint={drop} />
        {propsFor && <PropertiesDialog paths={propsFor} onClose={() => setPropsFor(null)} onError={(m) => say(m, true)} />}

        {driveMenu && (
          <Menu
            x={driveMenu.x}
            y={driveMenu.y}
            label={driveMenu.place.name}
            onClose={() => setDriveMenu(null)}
            entries={[
              { label: 'Open', icon: FolderOpen, keys: 'Enter', run: () => navigate(driveMenu.place.path) },
              ...(props.onOpenTab ? [{ label: 'Open in new tab', icon: Plus, run: () => props.onOpenTab?.(driveMenu.place.path) }] : []),
              { label: `${APPS.files.short} (new window)`, icon: SquareArrowOutUpRight, run: () => window.facet.openApp('files', [driveMenu.place.path]) },
              null,
              { label: 'Copy path', icon: Link, run: () => window.facet.fs.copyPath([driveMenu.place.path]) },
              ...(driveMenu.place.remote
                ? []
                : [
                    { label: 'Show what takes space', icon: LayoutDashboard, run: () => setTool({ kind: 'usage', root: driveMenu.place.path }) },
                    { label: 'Find duplicates', icon: DupIcon, run: () => setTool({ kind: 'dups', root: driveMenu.place.path }) }
                  ]),
              // Never the drive Windows runs from.
              ...(driveMenu.place.remote || driveMenu.place.path.slice(0, 2).toUpperCase() === (systemDrive ?? 'C:')
                ? []
                : [{ label: 'Format…', icon: HardDrive, run: () => window.facet.fs.shellDialog('format', driveMenu.place.path) }]),
              null,
              { label: 'Properties', icon: Info, keys: 'Alt Enter', run: () => setPropsFor([driveMenu.place.path]) }
            ]}
          />
        )}

        {confirmDelete && (
          <div className="modal-backdrop" onClick={() => setConfirmDelete(null)}>
            <EscapeCloses onClose={() => setConfirmDelete(null)} />
            <div className="modal" role="alertdialog" aria-label="Delete permanently" onClick={(e) => e.stopPropagation()}>
              <h3>Permanently delete {confirmDelete.length === 1 ? `“${confirmDelete[0].split(/[/\\]/).pop()}”` : `${confirmDelete.length.toLocaleString()} items`}?</h3>
              <p className="setting-hint">They skip the Recycle Bin and can't be restored. Items in use by other programs are left alone.</p>
              <div className="modal-actions">
                <button className="btn" autoFocus onClick={() => setConfirmDelete(null)}>
                  Cancel
                </button>
                <button className="btn" onClick={() => trash(confirmDelete)}>
                  Recycle Bin instead
                </button>
                <button className="btn danger" onClick={() => deleteForever(confirmDelete)}>
                  Delete permanently
                </button>
              </div>
            </div>
          </div>
        )}
    </>
  )

  if (zyvera)
    return (
      <>
        <TitleBar />
        <TextFieldMenus />
        <ClashHost />
        <main className="content files" onClick={() => menu && setMenu(null)}>
          {body}
        </main>
      </>
    )
  return (
    <div className={`files-pane${active && split ? ' active' : ''}`} hidden={!props.visible} onClick={() => menu && setMenu(null)} onMouseDownCapture={props.onActivate}>
      {body}
    </div>
  )
}

export function PlaceButton({ place, active, onClick }: { place: Place; active: boolean; onClick(): void }) {
  const Icon = PLACE_ICON[place.kind]
  const used = place.total ? (place.total - (place.free ?? 0)) / place.total : 0
  return (
    <button className={`place${active ? ' active' : ''}`} data-drop={place.path} data-name={place.name} onClick={onClick} title={place.total ? `${place.path}\n${formatSize(place.free ?? 0)} free of ${formatSize(place.total)}` : place.path}>
      <Icon size={16} />
      <span className="place-name">{place.name}</span>
      {place.total ? (
        <span className="meter tiny">
          <span style={{ width: `${used * 100}%` }} className={1 - used < 0.1 ? 'low' : ''} />
        </span>
      ) : null}
    </button>
  )
}

function PathBar(props: { path: string; places: Place[]; showHidden: boolean; editing: boolean; setEditing(v: boolean): void; onGo(p: string): void; onError(m: string): void }) {
  const [text, setText] = useState(props.path)
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[]; label: string } | null>(null)
  useEffect(() => setText(props.path), [props.path, props.editing])

  const placeEntries = (): MenuEntry[] => [
    ...props.places.filter((p) => p.kind !== 'drive').map((p) => ({ label: p.name, icon: PLACE_ICON[p.kind], run: () => props.onGo(p.path) })),
    null,
    { label: 'This PC', icon: Monitor, run: () => props.onGo(THIS_PC) },
    ...props.places.filter((p) => p.kind === 'drive').map((p) => ({ label: p.name, icon: HardDrive, run: () => props.onGo(p.path) })),
    { label: 'Network', icon: Network, run: () => props.onGo(NETWORK) }
  ]

  /** The folders inside dir, like Explorer's chevron menus. */
  const openFolders = async (dir: string | null, at: DOMRect): Promise<void> => {
    if (dir === null) return setMenu({ x: at.left, y: at.bottom + 4, entries: placeEntries(), label: 'Places' })
    const r = await window.facet.fs.list(dir)
    const folders = r.entries.filter((e) => e.isDir && (props.showHidden || !e.hidden)).sort((a, b) => naturalCompare(a.name, b.name))
    const entries: MenuEntry[] = folders.slice(0, 300).map((e) => ({ label: e.name, icon: FolderOpen, run: () => props.onGo(e.path) }))
    if (folders.length > 300) entries.push({ label: `${(folders.length - 300).toLocaleString()} more: open the folder`, icon: FolderOpen, run: () => props.onGo(dir) })
    if (!entries.length) entries.push({ label: r.error ? "Can't open this folder" : 'No folders inside', disabled: true })
    setMenu({ x: at.left, y: at.bottom + 4, entries, label: 'Folders' })
  }

  const contextMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    const all = crumbs(props.path)
    setMenu({
      x: e.clientX,
      y: e.clientY,
      label: 'Address',
      entries: [
        { label: 'Copy address', icon: Copy, run: () => window.facet.fs.copyPath([props.path]) },
        { label: 'Edit address', icon: Pencil, keys: 'Ctrl L', run: () => props.setEditing(true) },
        null,
        ...(all.length > 1
          ? [{ label: 'Location', icon: FolderTree, sub: all.slice(0, -1).reverse().map((c) => ({ label: c.path, icon: FolderOpen, run: () => props.onGo(c.path) })) }]
          : []),
        { label: 'Places', icon: Home, sub: placeEntries() }
      ]
    })
  }

  if (props.editing) {
    return (
      <form
        className="pathbar editing"
        data-paste-go
        onSubmit={async (e) => {
          e.preventDefault()
          let p = text.trim().replace(/^"|"$/g, '')
          // %temp%, %appdata%\x, shell:startup and ~, like Explorer's address bar.
          p = (await window.facet.fs.resolve(p)) ?? p
          if (/^[a-z]:$/i.test(p)) p += '\\'
          if (!p) return props.onGo(THIS_PC)
          if (/^network$/i.test(p)) return props.onGo(NETWORK)
          if (/^(recycle ?bin|shell:recyclebinfolder)$/i.test(p)) return props.onGo(RECYCLE)
          if (/^this ?pc$/i.test(p)) return props.onGo(THIS_PC)
          p = p.replace(/^\/\/(?=[^/])/, '\\\\')
          // \\server alone: its shared folders (checked when listed).
          const unc = splitUnc(p)
          if (unc && !unc.share) return props.onGo(`\\\\${unc.server}`)
          if (await window.facet.fs.exists(p)) props.onGo(p)
          else props.onError(`Can't find “${p}”.`)
        }}
      >
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onBlur={(e) => !(e.relatedTarget as Element | null)?.closest('.context-menu') && props.setEditing(false)} onKeyDown={(e) => e.key === 'Escape' && props.setEditing(false)} spellCheck={false} aria-label="Folder path" onFocus={(e) => e.target.select()} placeholder="A folder, or %temp%, shell:startup…" />
      </form>
    )
  }
  const all = crumbs(props.path)
  // Deep paths: keep the drive and the last three folders; "…" opens the full path for editing.
  const parts = all.length > 5 ? [all[0], null, ...all.slice(-3)] : all
  const network = props.path === NETWORK || !!splitUnc(props.path)
  return (
    <div className="pathbar" onClick={(e) => e.target === e.currentTarget && props.setEditing(true)} onContextMenu={contextMenu} title="Click to type a path (Ctrl+L)">
      {network ? (
        <button className="crumb" onClick={() => props.onGo(NETWORK)} aria-label="Network">
          <Network size={14} />
        </button>
      ) : (
        <button className="crumb" onClick={() => props.onGo(THIS_PC)} aria-label="This PC">
          <Monitor size={14} />
        </button>
      )}
      {parts.map((c, i) => {
        // The chevron lists the folders inside the crumb before it (the first: places and drives).
        const before = c ? all[all.indexOf(c) - 1] : null
        const dir = i === 0 ? (network ? NETWORK : null) : before?.path ?? null
        return (
          <span key={c?.path ?? 'more'} className="crumb-wrap">
            {c ? (
              <button className="crumb-sep" aria-label={`Folders in ${before?.name ?? 'This PC'}`} title="Folders here" onClick={(e) => void openFolders(dir === NETWORK ? null : dir, e.currentTarget.getBoundingClientRect())}>
                <ChevronRight size={13} />
              </button>
            ) : (
              <ChevronRight size={13} className="crumb-sep" />
            )}
            {c ? (
              <button className="crumb" onClick={() => props.onGo(c.path)}>
                {c.name}
              </button>
            ) : (
              <button className="crumb" onClick={() => props.setEditing(true)} title={props.path} aria-label="Show full path">
                …
              </button>
            )}
          </span>
        )
      })}
      {all.length > 0 && props.path !== NETWORK && (
        <span className="crumb-end">
          <button className="crumb-sep" aria-label="Folders here" title="Folders here" onClick={(e) => void openFolders(props.path, e.currentTarget.getBoundingClientRect())}>
            <ChevronRight size={13} />
          </button>
        </span>
      )}
      <span className="pathbar-fill" onClick={() => props.setEditing(true)} />
      {menu && <Menu entries={menu.entries} x={menu.x} y={menu.y} label={menu.label} onClose={() => setMenu(null)} />}
    </div>
  )
}

interface ItemProps {
  entry: FileEntry
  list: boolean
  selected: boolean
  cut: boolean
  /** Search results: the folder the item is in, relative to the one searched. */
  location?: string
  /** Search inside files: what matched (shown instead of the folder), and the length of the words. */
  match?: ContentHit
  matchLength?: number
  renaming: boolean
  onMouseDown(e: React.MouseEvent): void
  onOpen(): void
  onContext(e: React.MouseEvent): void
  onRename(name: string): void
  onDragStart(e: React.DragEvent): void
  /** A drop would go into this folder. */
  dropTarget?: boolean
  /** A folder's size, once counted (null: too big to count quickly). */
  dirSize?: number | null
  /** Its colour tag. */
  tag?: TagId
  /** Windows' icon for it (apps, shortcuts, folders with their own icon), as a data URL. */
  sysIcon?: string | null
  /** Its git state (M, A, D, R, ?, U, !), when the folder is in a repository. */
  git?: string
  gitColumn?: boolean
  /** Big pictures, names only on hover. */
  gallery?: boolean
  /** A folder's colour, chosen by the user. */
  tint?: string
}

const GIT_LABEL: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', '?': 'Untracked', U: 'Conflict', '!': 'Ignored', T: 'Type changed' }
const GIT_CLASS: Record<string, string> = { M: 'm', A: 'a', D: 'd', R: 'a', C: 'a', '?': 'u', U: 'x', '!': 'i', T: 'm' }

function Item({ entry: e, list, selected, cut, location, match, matchLength = 0, renaming, onMouseDown, onOpen, onContext, onRename, onDragStart, dropTarget, dirSize, tag, sysIcon, git, gitColumn, gallery, tint }: ItemProps) {
  const kind = kindOf(e)
  const Icon = KIND_ICON[kind]
  const thumb = !list && (kind === 'image' || kind === 'video' || kind === 'pdf')
  const color = tint ?? KIND_COLOR[kind]
  const cls = `${list ? 'list-row' : 'grid-item'}${thumb ? ' has-thumb' : ''}${selected ? ' selected' : ''}${dropTarget ? ' drop-target' : ''}${cut ? ' cut' : ''}${e.hidden ? ' hidden-file' : ''}`

  const dot = tag && !renaming ? <span className="tag-dot" style={{ background: tagInfo(tag)?.color }} title={`${tagInfo(tag)?.name} tag`} /> : null
  const name = renaming ? (
    <RenameBox name={e.name} isDir={e.isDir} onDone={onRename} />
  ) : (
    <span className={`item-name${git ? ` git-${GIT_CLASS[git] ?? 'm'}` : ''}`}>
      {e.name}
      {dot}
    </span>
  )
  const sys = (size: number) =>
    sysIcon ? (
      <span className={`sys-icon-wrap${e.ext === 'lnk' || e.ext === 'url' ? ' shortcut' : ''}`} style={{ width: size, height: size }}>
        <img src={sysIcon} width={size} height={size} className="item-icon sys-icon" alt="" draggable={false} />
      </span>
    ) : null

  return (
    <div
      className={cls}
      data-path={e.path}
      role="row"
      aria-selected={selected}
      draggable={!renaming}
      title={location !== undefined ? e.path : undefined}
      onMouseDown={onMouseDown}
      onDoubleClick={onOpen}
      onContextMenu={onContext}
      onDragStart={onDragStart}
    >
      {list ? (
        <>
          <span className="col col-name">
            {sys(16) ?? <Icon size={16} color={color} fill={tint ? `${tint}55` : 'none'} className="item-icon" />}
            {name}
          </span>
          {match ? (
            <span className="col col-folder col-match" title={`${match.where}${match.count > 1 ? ` · ${match.count} matches` : ''} · in ${location || '.'}`}>
              {match.snippet.slice(0, match.at)}
              <mark>{match.snippet.slice(match.at, match.at + matchLength)}</mark>
              {match.snippet.slice(match.at + matchLength)}
            </span>
          ) : location !== undefined ? (
            <span className="col col-folder">
              <bdi>{location || '.'}</bdi>
            </span>
          ) : null}
          <span className="col col-modified">{e.modified ? dateFmt.format(e.modified) : ''}</span>
          {location === undefined && <span className="col col-type">{typeLabel(e)}</span>}
          {/* No date yet = a quick listing or a search result whose details haven't come: no size either. */}
          <span className="col col-size">{e.isDir ? (typeof dirSize === 'number' ? formatSize(dirSize) : '') : !e.modified ? '' : formatSize(e.size)}</span>
          {gitColumn && <span className={`col col-git${git ? ` git-${GIT_CLASS[git] ?? 'm'}` : ''}`}>{git ? (e.isDir && git === 'M' ? 'Changes inside' : (GIT_LABEL[git] ?? git)) : ''}</span>}
        </>
      ) : (
        <>
          <span className="grid-thumb" title={gallery ? e.name : undefined}>
            {thumb ? <Thumb path={e.path} size={gallery ? 384 : 192} fallback={<Icon size={gallery ? 72 : 44} color={color} strokeWidth={1.4} />} /> : (sys(gallery ? 72 : 44) ?? <Icon size={gallery ? 72 : 44} color={color} fill={tint ? `${tint}55` : 'none'} strokeWidth={1.4} />)}
          </span>
          {name}
        </>
      )}
    </div>
  )
}

/**
 * A PDF over the file list, in Chromium's own PDF viewer (pages, zoom, find, rotate, print).
 * Links in the PDF open in Auralis (see will-frame-navigate in the main process).
 */
function PdfViewer({ name, path, onClose, onAuralis, onDocura, onDefault }: { name: string; path: string; onClose(): void; onAuralis(): void; onDocura(): void; onDefault(): void }) {
  return (
    <div className="pdf-viewer" role="dialog" aria-label={name}>
      <div className="pdf-bar">
        <button className="icon-btn" onClick={onClose} aria-label="Back to the folder (Esc)" title="Back to the folder (Esc)">
          <ArrowLeft size={16} />
        </button>
        <FileText size={15} color={KIND_COLOR.pdf} />
        <span className="pdf-name" title={path}>
          {name}
        </span>
        <span className="spacer" />
        <button className="tool-btn labeled" onClick={onDocura} title={`Open in ${APPS.pdf.name}`}>
          <AppIcon app="pdf" size={15} /> Open in {APPS.pdf.short}
        </button>
        <button className="tool-btn labeled" onClick={onAuralis} title={`Open in ${APPS.browser.name}`}>
          <Globe size={15} /> Open in {APPS.browser.short}
        </button>
        <button className="tool-btn labeled" onClick={onDefault}>
          <SquareArrowOutUpRight size={15} /> Default app
        </button>
        <button className="icon-btn" onClick={onClose} aria-label="Close (Esc)" title="Close (Esc)">
          <X size={16} />
        </button>
      </div>
      <iframe className="pdf-frame" src={mediaUrl('file', path)} title={name} />
    </div>
  )
}

/** Shell thumbnails load lazily as items scroll into view. */
function Thumb({ path, fallback, size = 192 }: { path: string; fallback: React.ReactNode; size?: number }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <>{fallback}</>
  return <img src={mediaUrl('thumb', path, { s: size })} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
}

function RenameBox({ name, isDir, onDone }: { name: string; isDir: boolean; onDone(name: string): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current!
    el.focus()
    // Select the name without the extension, like Explorer.
    const dot = isDir ? -1 : name.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : name.length)
  }, [name, isDir])
  const finish = (v: string): void => {
    if (done.current) return
    done.current = true
    onDone(v)
  }
  return (
    <input
      ref={ref}
      className="rename-box"
      defaultValue={name}
      spellCheck={false}
      aria-label="New name"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(e.currentTarget.value)
        if (e.key === 'Escape') finish(name)
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  )
}

interface PreviewProps {
  entry: FileEntry | null
  /** The entry is inside an archive: previews come from an extracted copy. */
  inArchive: boolean
  count: number
  total: number
  onOpen(e: FileEntry): void
  onQuickLook?: () => void
  /** Set when the entry is an archive that can be extracted. */
  onExtract?: () => void
}

function Preview({ entry, inArchive, count, total, onOpen, onQuickLook, onExtract }: PreviewProps) {
  const [text, setText] = useState<{ text: string; truncated: boolean } | null>(null)
  const [stat, setStat] = useState<FileStat | null>(null)
  const [folder, setFolder] = useState<{ size: number; items: number } | null>(null)
  /** The file shown: the entry itself, or (inside an archive) its extracted temporary copy once ready. */
  const [real, setReal] = useState<string | null>(null)
  const kind = entry ? kindOf(entry) : 'other'
  /** Photos and videos: size in pixels, length, and a photo's camera details. */
  const [media, setMedia] = useState<{ w?: number; h?: number; duration?: number; photo?: PhotoInfo | null }>({})
  useEffect(() => {
    setMedia({})
    if (!real || kind !== 'image' || !/\.(jpe?g|jfif)$/i.test(real)) return
    let live = true
    void window.facet.vexa.readBytes(real, 256 * 1024).then((b) => live && b && setMedia((m) => ({ ...m, photo: readExif(b) })))
    return () => {
      live = false
    }
  }, [real, kind])

  useEffect(() => {
    setText(null)
    setStat(null)
    setFolder(null)
    setReal(null)
    if (!entry) return
    let cancelled = false
    const textLike = (kind === 'code' || kind === 'text' || kind === 'sheet' || (kind === 'other' && entry.size < 512 * 1024)) && !isOffice(entry)
    const show = (p: string): void => {
      setReal(p)
      if (textLike) window.facet.fs.readText(p, 64 * 1024).then((t) => !cancelled && setText(t))
    }
    if (!inArchive) {
      window.facet.fs.stat(entry.path).then((s) => !cancelled && setStat(s))
      show(entry.path)
      return () => {
        cancelled = true
      }
    }
    // Inside an archive: extract small previewable files, after a pause so arrowing through a list stays fast.
    const previewable = textLike || kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf' || isOffice(entry) || isFont(entry)
    if (entry.isDir || !previewable || entry.size > 64 * 1024 * 1024) return
    const t = setTimeout(async () => {
      const r = await window.facet.archive.open(entry.path)
      if (!cancelled && r.ok && r.paths?.[0]) show(r.paths[0])
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [entry, kind, inArchive])

  if (!entry) {
    return (
      <aside className="files-preview empty">
        <Eye size={28} />
        <p className="setting-hint">{count > 1 ? `${count} items selected${total ? ` · ${formatSize(total)}` : ''}` : 'Select a file to preview it.'}</p>
      </aside>
    )
  }

  const Icon = KIND_ICON[kind]
  let body: React.ReactNode
  if (kind === 'image' && real)
    body = <img className="preview-image" src={mediaUrl('file', real)} alt={entry.name} onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget
          setMedia((m) => ({ ...m, w, h }))
        }} />
  else if (kind === 'video' && real)
    body = (
      <video
        className="preview-video"
        src={mediaUrl('file', real)}
        controls
        preload="metadata"
        onLoadedMetadata={(e) => {
          const { videoWidth, videoHeight, duration } = e.currentTarget
          setMedia((m) => ({ ...m, w: videoWidth || undefined, h: videoHeight || undefined, duration }))
        }}
      />
    )
  else if (kind === 'audio' && real) body = <audio className="preview-audio" src={mediaUrl('file', real)} controls preload="metadata" onLoadedMetadata={(e) => {
          const { duration } = e.currentTarget
          setMedia((m) => ({ ...m, duration }))
        }} />
  // Chromium's viewer without its toolbar and page list: just the pages, scrollable.
  else if (kind === 'pdf' && real) body = <iframe className="preview-pdf" src={`${mediaUrl('file', real)}#toolbar=0&navpanes=0`} title={entry.name} />

  else if (real && isOffice(entry)) body = <OfficeView path={real} compact />
  else if (real && isFont(entry)) body = <FontView path={real} compact />
  else if (real && kind === 'archive') body = <ArchiveTree path={real} archiveSize={entry.size} compact />
  else if (real && isModel(entry.name))
    body = (
      <Suspense fallback={<Icon size={72} color={KIND_COLOR[kind]} strokeWidth={1.2} className="preview-icon" />}>
        <ModelView path={real} />
      </Suspense>
    )
  else if (text && looksBinary(text.text) && real) body = <HexView path={real} compact />
  else if (real && !text && !entry.isDir && kind === 'other') body = <HexView path={real} compact />
  else if (text) body = <pre className="preview-text">{text.text}{text.truncated ? '\n…' : ''}</pre>
  else body = <Icon size={72} color={KIND_COLOR[kind]} strokeWidth={1.2} className="preview-icon" />

  const rows: [string, string][] = [
    ['Type', typeLabel(entry)],
    ...(entry.isDir ? [] : ([['Size', formatSize(entry.size)]] as [string, string][])),
    ...(entry.isDir && folder ? ([['Contents', `${folder.items.toLocaleString()} items · ${formatSize(folder.size)}`]] as [string, string][]) : []),
    ...(media.photo?.taken ? ([['Taken', media.photo.taken]] as [string, string][]) : []),
    ...(media.w && media.h ? ([['Dimensions', `${media.w.toLocaleString()} × ${media.h.toLocaleString()}${media.w * media.h > 1_000_000 ? ` (${((media.w * media.h) / 1_000_000).toFixed(1)} MP)` : ''}`]] as [string, string][]) : []),
    ...(media.duration && isFinite(media.duration) ? ([['Length', formatTime(media.duration)]] as [string, string][]) : []),
    ...(media.photo?.camera ? ([['Camera', media.photo.camera]] as [string, string][]) : []),
    ...(media.photo?.lens ? ([['Lens', media.photo.lens]] as [string, string][]) : []),
    ...(media.photo?.exposure ? ([['Exposure', media.photo.exposure]] as [string, string][]) : []),
    ['Modified', entry.modified ? dateFmt.format(entry.modified) : '—'],
    ['Created', entry.created ? dateFmt.format(entry.created) : '—'],
    ...(stat?.accessed ? ([['Opened', dateFmt.format(stat.accessed)]] as [string, string][]) : [])
  ]

  return (
    <aside className="files-preview">
      <div className="preview-body">{body}</div>
      <div className="preview-name" title={entry.path}>
        {entry.name}
        {entry.isLink && <Link size={12} className="dim" />}
      </div>
      <dl className="preview-meta">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        {media.photo?.gps && (
          <div>
            <dt>Place</dt>
            <dd>
              <button
                className="link-btn"
                title="Opens OpenStreetMap in Auralis"
                onClick={() => {
                  const { lat, lon } = media.photo!.gps!
                  window.facet.openApp('browser', [`https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=15/${lat.toFixed(5)}/${lon.toFixed(5)}`])
                }}
              >
                {media.photo.gps.lat.toFixed(4)}, {media.photo.gps.lon.toFixed(4)} · Show on map
              </button>
            </dd>
          </div>
        )}
      </dl>
      <div className="preview-actions">
        <button className="btn primary" onClick={() => onOpen(entry)}>
          {entry.isDir ? <FolderOpen size={14} /> : isMedia(entry.path, entry.size) ? <Play size={14} /> : <SquareArrowOutUpRight size={14} />}
          {entry.isDir ? 'Open' : isMedia(entry.path, entry.size) ? `Play in ${APPS.player.short}` : 'Open'}
        </button>
        {onQuickLook && !entry.isDir && (
          <button className="btn" onClick={onQuickLook} title="Quick Look (Space)">
            <Eye size={14} /> Quick Look
          </button>
        )}
        {onExtract && (
          <button className="btn" onClick={onExtract}>
            <PackageOpen size={14} /> Extract
          </button>
        )}
        {entry.isDir && !folder && !inArchive && (
          <button className="btn" onClick={() => window.facet.fs.folderSize(entry.path).then(setFolder)}>
            Calculate size
          </button>
        )}
      </div>
    </aside>
  )
}

type MenuActions = Record<
  | 'open'
  | 'openNewTab'
  | 'openOtherPane'
  | 'changeIcon'
  | 'copyOther'
  | 'moveOther'
  | 'openPlayer'
  | 'openNewWindow'
  | 'openEditor'
  | 'openDefault'
  | 'share'
  | 'shortcut'
  | 'properties'
  | 'undo'
  | 'usage'
  | 'duplicates'
  | 'compare'
  | 'terminal'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'copyPath'
  | 'rename'
  | 'trash'
  | 'newFolder'
  | 'newFile'
  | 'refresh'
  | 'extractHere'
  | 'extractTo'
  | 'compress'
  | 'addToArchive'
  | 'test'
  | 'addFiles'
  | 'openAuralis'
  | 'openLocation'
  | 'openWith'
  | 'openLumora'
  | 'openDocura'
  | 'openZyvera',
  (how?: { shift: boolean }) => void
>

interface ContextMenuProps {
  menu: Menu
  /** What Ctrl+Z would undo ("Move 3 items"), if anything. */
  undoLabel?: string
  /** Colour tags for the selection, and starring a folder (in the sidebar). */
  tagging?: { current?: TagId; set(t: TagId | null): void; star?: { on: boolean; toggle(): void } }
  /** Folders only: their colour. */
  coloring?: { current?: string; set(color: string | null): void }
  count: number
  canPaste: boolean
  /** The archive the folder is in, if any. */
  archive: string | null
  /** The archive can be changed (add, rename, delete). */
  editable: boolean
  /** The selection has archive files that can be extracted. */
  hasArchives: boolean
  /** The list shows search results (offer to open the item's folder). */
  searching: boolean
  /** Folders can open in a new tab. */
  tabs: boolean
  /** Two panes: open in, copy to and move to the other one. */
  split: boolean
  /** The selection has files (Share attaches files, not folders). */
  hasFiles: boolean
  onClose(): void
  actions: MenuActions
}

function ContextMenu({ menu, count, canPaste, archive, editable, hasArchives, searching, tabs, split, hasFiles, undoLabel, tagging, coloring, onClose, actions }: ContextMenuProps) {
  const t = menu.target
  const archiveName = archive?.split(/[\\/]/).pop() ?? ''
  const stem = (name: string): string => name.replace(/\.(tar\.\w+|[^.]+)$/i, '')
  const media = !!t && !t.isDir && isMedia(t.path, t.size)
  const pdf = !!t && kindOf(t) === 'pdf'
  const image = !!t && kindOf(t) === 'image'
  const archiveFile = !!t && !t.isDir && isArchiveName(t.name)

  let entries: MenuEntry[]
  if (archive && t) {
    // An item inside an archive: open, copy out and extract; ZIP, 7z, TAR and WIM can be changed too.
    entries = [
      {
        tools: [
          { label: 'Copy', icon: Copy, run: actions.copy, keys: 'Ctrl C' },
          ...(editable && count === 1 ? [{ label: 'Rename', icon: Pencil, run: actions.rename, keys: 'F2' }] : []),
          ...(editable ? [{ label: 'Delete from archive', icon: Trash2, run: actions.trash, keys: 'Del', danger: true }] : [])
        ]
      },
      null,
      { label: 'Open', icon: t.isDir ? FolderOpen : SquareArrowOutUpRight, run: actions.open, keys: 'Enter' },
      {
        label: 'Open with',
        icon: AppWindow,
        sub: [
          ...(image ? [{ label: APPS.images.short, icon: ImageIcon, run: actions.openLumora }] : []),
          ...(pdf ? [{ label: APPS.pdf.short, icon: FileText, run: actions.openDocura }, { label: APPS.browser.short, icon: Globe, run: actions.openAuralis }] : []),
          ...(t.isDir ? [] : [{ label: 'Default app', icon: SquareArrowOutUpRight, run: actions.openDefault }])
        ]
      },
      null,
      { label: 'Extract to…', icon: FolderOpen, run: actions.extractTo }
    ]
  } else if (archive) {
    // The empty space inside an archive.
    entries = [
      ...(editable
        ? [
            { label: 'Add files…', icon: FilePlus, run: actions.addFiles },
            { label: 'New folder', icon: FolderPlus, run: actions.newFolder, keys: 'Ctrl Shift N' },
            ...(canPaste ? [{ label: 'Paste into archive', icon: ClipboardPaste, run: actions.paste, keys: 'Ctrl V' }] : []),
            null
          ]
        : []),
      { label: `Extract all to “${stem(archiveName)}”`, icon: PackageOpen, run: actions.extractHere },
      { label: 'Test archive', icon: ShieldCheck, run: actions.test },
      null,
      { label: 'Refresh', icon: RotateCw, run: actions.refresh, keys: 'F5' }
    ]
  } else if (t) {
    const oneArchive = count === 1 && !t.isDir && isArchiveName(t.name)
    entries = [
      {
        tools: [
          { label: 'Cut', icon: Scissors, run: actions.cut, keys: 'Ctrl X' },
          { label: 'Copy', icon: Copy, run: actions.copy, keys: 'Ctrl C' },
          { label: count > 1 ? `Rename ${count} items` : 'Rename', icon: Pencil, run: actions.rename, keys: 'F2' },
          ...(hasFiles ? [{ label: 'Share by e-mail (Elaris)', icon: Share2, run: actions.share }] : []),
          { label: 'Move to Recycle Bin', icon: Trash2, run: actions.trash, keys: 'Del · Shift: permanently', danger: true }
        ]
      },
      null,
      { label: 'Open', icon: t.isDir ? FolderOpen : SquareArrowOutUpRight, run: actions.open, keys: 'Enter' },
      ...(t.isDir && tabs ? [{ label: 'Open in new tab', icon: Plus, run: actions.openNewTab, keys: 'Middle click' }] : []),
      ...(t.isDir && split ? [{ label: 'Open in the other pane', icon: ChevronsRight, run: actions.openOtherPane }] : []),
      ...(split ? [{ label: 'Copy to the other pane', icon: Copy, run: actions.copyOther, keys: 'F5' }] : []),
      ...(split && !archive ? [{ label: 'Move to the other pane', icon: Scissors, run: actions.moveOther, keys: 'F6' }] : []),
      ...(searching ? [{ label: 'Open file location', icon: FolderSearch, run: actions.openLocation, keys: 'Ctrl Enter' }] : []),
      {
        label: 'Open with',
        icon: AppWindow,
        sub: [
          ...(media ? [{ label: APPS.player.short, icon: Play, run: actions.openPlayer }] : []),
          ...(image ? [{ label: APPS.images.short, icon: ImageIcon, run: actions.openLumora }] : []),
          ...(pdf ? [{ label: APPS.pdf.short, icon: FileText, run: actions.openDocura }] : []),
          ...(pdf ? [{ label: APPS.browser.short, icon: Globe, run: actions.openAuralis }] : []),
          ...(archiveFile ? [{ label: APPS.archiver.short, icon: FileArchive, run: actions.openZyvera }] : []),
          ...(!media && !pdf && !image && !archiveFile ? [{ label: t.isDir ? `${APPS.editor.short} (open folder)` : APPS.editor.short, icon: Code, run: actions.openEditor }] : []),
          ...(t.isDir ? [{ label: `${APPS.files.short} (new window)`, icon: SquareArrowOutUpRight, run: actions.openNewWindow }] : []),
          null,
          ...(t.isDir ? [] : [{ label: 'Default app', icon: SquareArrowOutUpRight, run: actions.openDefault }]),
          ...(!t.isDir && count === 1 ? [{ label: 'Choose another app…', icon: AppWindow, run: actions.openWith }] : [])
        ]
      },
      null,
      {
        label: 'Zyvera',
        icon: FileArchive,
        sub: [
          ...(hasArchives
            ? [
                { label: oneArchive ? `Extract to “${stem(t.name)}”` : 'Extract each to its own folder', icon: PackageOpen, run: actions.extractHere },
                { label: 'Extract to…', icon: FolderOpen, run: actions.extractTo },
                ...(count === 1 ? [{ label: 'Test archive', icon: ShieldCheck, run: actions.test }] : []),
                null
              ]
            : []),
          { label: 'Add to archive…', icon: FileArchive, run: actions.addToArchive },
          { label: 'Compress to ZIP', icon: FileArchive, run: actions.compress }
        ]
      },
      null,
      ...(tagging
        ? [
            {
              label: 'Tag',
              icon: tagging.current ? tagDot(tagInfo(tagging.current)?.color ?? '#888') : Tag,
              sub: [...TAGS.map((x) => ({ label: x.id === tagging.current ? `${x.name} ✓` : x.name, icon: tagDot(x.color), run: () => tagging.set(x.id) })), null, { label: 'No tag', icon: X, run: () => tagging.set(null) }]
            },
            ...(tagging.star ? [{ label: tagging.star.on ? 'Remove from sidebar' : 'Add to sidebar', icon: tagging.star.on ? StarOff : Star, run: tagging.star.toggle }] : []),
            null
          ]
        : []),
      ...(t.isDir && count === 1 && !searching ? [{ label: 'Show what takes space', icon: LayoutDashboard, run: actions.usage }, { label: 'Find duplicates', icon: DupIcon, run: actions.duplicates }, { label: 'Compare with…', icon: Columns2, run: actions.compare }, { label: 'Open in Terminal', icon: SquareTerminal, run: actions.terminal }, null] : []),
      { label: 'Create shortcut', icon: Forward, run: actions.shortcut },
      ...(coloring
        ? [
            {
              label: 'Folder colour',
              icon: Palette,
              sub: [...FOLDER_COLORS.map((c) => ({ label: c.color === coloring.current ? `${c.name} ✓` : c.name, icon: tagDot(c.color), run: () => coloring.set(c.color) })), null, { label: 'No colour', icon: X, run: () => coloring.set(null) }]
            }
          ]
        : []),
      ...(count === 1 && !archive && (t.isDir || t.ext === 'lnk') ? [{ label: 'Change icon…', icon: Shapes, run: actions.changeIcon }] : []),
      { label: 'Copy path', icon: Link, run: actions.copyPath, keys: 'Ctrl Shift C' },
      null,
      { label: 'Properties', icon: Info, run: actions.properties, keys: 'Alt Enter' }
    ]
  } else {
    // Empty space in a folder.
    entries = [
      {
        label: 'New',
        icon: Plus,
        sub: [
          { label: 'Folder', icon: FolderPlus, run: actions.newFolder, keys: 'Ctrl Shift N' },
          { label: 'Text file', icon: FilePlus, run: actions.newFile }
        ]
      },
      null,
      ...(canPaste ? [{ label: 'Paste', icon: ClipboardPaste, run: actions.paste, keys: 'Ctrl V' }] : []),
      ...(undoLabel && !archive ? [{ label: `Undo ${undoLabel.charAt(0).toLowerCase()}${undoLabel.slice(1)}`, icon: Undo2, run: actions.undo, keys: 'Ctrl Z' }] : []),
      { label: 'Copy folder path', icon: Link, run: actions.copyPath },
      ...(!archive ? [null, { label: 'Show what takes space', icon: LayoutDashboard, run: actions.usage }, { label: 'Find duplicates', icon: DupIcon, run: actions.duplicates }, { label: split ? 'Compare with the other pane' : 'Compare with…', icon: Columns2, run: actions.compare }, { label: 'Open in Terminal', icon: SquareTerminal, run: actions.terminal }] : []),
      null,
      { label: 'Refresh', icon: RotateCw, run: actions.refresh, keys: 'F5' },
      { label: 'Properties', icon: Info, run: actions.properties }
    ]
  }

  return <Menu entries={entries} x={menu.x} y={menu.y} onClose={onClose} label={t ? t.name : 'Folder'} />
}

// ---------- Vexa's window: two sides, each with its own tabs ----------

interface VexaTab {
  id: string
  /** The folder the tab shows (null: the home folder). */
  path: string | null
}
interface Side {
  tabs: VexaTab[]
  active: string
}
interface Layout {
  sides: [Side, Side]
  split: boolean
  /** The side keys and the sidebar act on. */
  focus: 0 | 1
}

const LAYOUT_KEY = 'facet.vexa.layout'
let tabSeq = 0
const newTab = (path: string | null): VexaTab => ({ id: `t${Date.now().toString(36)}${(tabSeq++).toString(36)}`, path })
const freshSide = (path: string | null): Side => {
  const t = newTab(path)
  return { tabs: [t], active: t.id }
}

/** The tabs of the last window, unless Vexa was opened on a folder (then just that folder). */
function initialLayout(launch: string | undefined): Layout {
  if (launch) return { sides: [freshSide(launch), freshSide(null)], split: false, focus: 0 }
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null') as { sides?: { tabs?: unknown; active?: unknown }[]; split?: unknown; focus?: unknown } | null
    const side = (x: { tabs?: unknown; active?: unknown } | undefined): Side => {
      const paths = Array.isArray(x?.tabs) ? x.tabs.filter((p): p is string => typeof p === 'string').slice(0, 30) : []
      if (!paths.length) return freshSide(null)
      const tabs = paths.map((p) => newTab(p))
      const i = typeof x?.active === 'number' ? Math.min(Math.max(0, x.active), tabs.length - 1) : 0
      return { tabs, active: tabs[i].id }
    }
    if (v && Array.isArray(v.sides)) return { sides: [side(v.sides[0]), side(v.sides[1])], split: v.split === true, focus: v.split === true && v.focus === 1 ? 1 : 0 }
  } catch {
    /* a damaged saved layout: start fresh */
  }
  return { sides: [freshSide(null), freshSide(null)], split: false, focus: 0 }
}

function tabLabel(path: string | null | undefined): string {
  if (path === THIS_PC) return 'This PC'
  if (path === NETWORK) return 'Network'
  if (path === RECYCLE) return 'Recycle Bin'
  if (path && isTagPath(path)) return `${tagInfo(path.slice(TAG_PREFIX.length))?.name ?? ''} tag`
  if (!path) return 'Home'
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.pop() ?? path
}

function TabIcon({ path }: { path: string | null | undefined }) {
  if (path === THIS_PC) return <Monitor size={13} />
  if (path === NETWORK || (path && splitUnc(path))) return <Network size={13} />
  if (path === RECYCLE) return <Trash2 size={13} />
  if (path && isTagPath(path)) return <Tag size={13} color={tagInfo(path.slice(TAG_PREFIX.length))?.color} />
  if (path && /^[a-z]:\\?$/i.test(path)) return <HardDrive size={13} />
  if (path && isArchiveName(path)) return <FileArchive size={13} />
  return <FolderOpen size={13} />
}

function TabRow(props: {
  side: 0 | 1
  data: Side
  info: Record<string, PaneInfo>
  focused: boolean
  split: boolean
  onSelect(id: string): void
  onClose(id: string): void
  onNew(): void
  onMenu(id: string, x: number, y: number): void
  onToggleSplit(): void
}) {
  const { data, info } = props
  return (
    <div className={`vexa-tabs${props.focused ? ' focused' : ''}`} role="tablist" aria-label={props.split ? (props.side === 0 ? 'Left pane tabs' : 'Right pane tabs') : 'Tabs'}>
      {data.tabs.map((t) => {
        const p = info[t.id]?.path ?? t.path
        const on = t.id === data.active
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={on}
            tabIndex={-1}
            className={`vexa-tab${on ? ' active' : ''}`}
            title={p || 'Home'}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                props.onClose(t.id)
              } else if (e.button === 0) props.onSelect(t.id)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              props.onMenu(t.id, e.clientX, e.clientY)
            }}
          >
            <TabIcon path={p} />
            <span className="vexa-tab-name">{tabLabel(p)}</span>
            {data.tabs.length > 1 && (
              <button
                className="vexa-tab-close"
                aria-label="Close tab (Ctrl+W)"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  props.onClose(t.id)
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )
      })}
      <button className="icon-btn vexa-tab-new" onClick={props.onNew} aria-label="New tab (Ctrl+T)" title="New tab (Ctrl+T)">
        <Plus size={14} />
      </button>
      <span className="spacer" />
      {(props.side === 1 || !props.split) && (
        <button className={`icon-btn${props.split ? ' pressed' : ''}`} onClick={props.onToggleSplit} aria-pressed={props.split} aria-label={props.split ? 'Close the second pane (F6)' : 'Two panes (F6)'} title={props.split ? 'Close the second pane (F6)' : 'Two panes side by side (F6)'}>
          <Columns2 size={15} />
        </button>
      )}
    </div>
  )
}

function Sidebar({ places, path, onGo, onSearch, onMenu }: { places: Place[]; path: string | null; onGo(p: string): void; onSearch(s: SavedSearch): void; onMenu(x: number, y: number, path: string, place: Place | null): void }) {
  useSavedVersion()
  const searches = savedSearches()
  const drives = places.filter((p) => p.kind === 'drive')
  const folders = places.filter((p) => p.kind !== 'drive')
  const [hint, setHint] = useState<{ x: number; y: number; text: string } | null>(null)
  const [over, setOver] = useState<HTMLElement | null>(null)
  useTagsVersion() // stars and tags shown here change from the menus
  const stars = starred()
  const counts = tagCounts()
  const target = (e: React.DragEvent): HTMLElement | null => (e.target as HTMLElement).closest<HTMLElement>('[data-drop]')
  useEffect(() => {
    over?.classList.add('drop-target')
    return () => over?.classList.remove('drop-target')
  }, [over])
  return (
    <aside
      className="files-sidebar"
      onContextMenu={(e) => {
        const el = (e.target as HTMLElement).closest<HTMLElement>('.place')
        if (!el) return
        e.preventDefault()
        const p = el.dataset.drop ?? (el.dataset.menu?.startsWith('search:') ? el.dataset.menu : el.dataset.menu === 'network' ? NETWORK : THIS_PC)
        onMenu(e.clientX, e.clientY, p, places.find((x) => x.path === p) ?? null)
      }}
      // Drop onto a place or drive: moved on the same drive, copied onto another (Ctrl copies, Shift moves, Alt links).
      onDragOver={(e) => {
        const el = target(e)
        if (!el || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        if (el.dataset.drop === RECYCLE || isTagPath(el.dataset.drop)) {
          e.dataTransfer.dropEffect = effectFor(e.dataTransfer, el.dataset.drop === RECYCLE ? 'move' : 'link')
          setOver(el)
          setHint({ x: e.clientX, y: e.clientY, text: el.dataset.drop === RECYCLE ? 'Move to Recycle Bin' : `Tag ${el.dataset.name}` })
          return
        }
        const mode = dropMode(dragSources, el.dataset.drop!, e)
        e.dataTransfer.dropEffect = effectFor(e.dataTransfer, mode)
        setOver(el)
        setHint({ x: e.clientX, y: e.clientY, text: `${mode ? DROP_VERB[mode] : 'Drop in'} ${el.dataset.name}` })
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOver(null)
          setHint(null)
        }
      }}
      onDrop={(e) => {
        const el = target(e)
        setOver(null)
        setHint(null)
        if (!el) return
        e.preventDefault()
        const own = !!dragSources
        const dropped = droppedPaths(e.dataTransfer)
        dragSources = null
        if (dropped.length && isTagPath(el.dataset.drop)) {
          setTag(dropped, el.dataset.drop!.slice(TAG_PREFIX.length) as TagId)
          return
        }
        if (dropped.length && el.dataset.drop === RECYCLE) {
          void window.facet.fs.trash(dropped).then((r) => {
            if (r.ok) record.trashed(dropped)
            recycleChanged()
          })
          return
        }
        if (dropped.length) void dropFiles(dropped, el.dataset.drop!, dropModeFor(e, dropped, el.dataset.drop!, own))
      }}
    >
      <DropHint hint={hint} />
      {folders.map((p) => (
        <PlaceButton key={p.id} place={p} active={path === p.path} onClick={() => onGo(p.path)} />
      ))}
      {stars.length > 0 && <div className="sidebar-divider" />}
      {stars.map((p) => {
        const name = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
        return (
          <button key={p} className={`place${path?.toLowerCase() === p.toLowerCase() ? ' active' : ''}`} data-drop={p} data-name={name} data-star onClick={() => onGo(p)} title={p}>
            <Star size={16} />
            <span className="place-name">{name}</span>
          </button>
        )
      })}
      {searches.length > 0 && <div className="sidebar-divider" />}
      {searches.map((x) => (
        <button key={x.id} className="place" data-menu={`search:${x.id}`} onClick={() => onSearch(x)} title={`Search “${x.query}”${x.content ? ' inside files' : ''} in ${x.root}`}>
          {x.content ? <FileSearch size={16} /> : <Search size={16} />}
          <span className="place-name">{x.name}</span>
        </button>
      ))}
      <div className="sidebar-divider" />
      <button className={`place${path === THIS_PC ? ' active' : ''}`} data-menu="pc" onClick={() => onGo(THIS_PC)}>
        <Monitor size={16} />
        <span className="place-name">This PC</span>
      </button>
      {drives.map((p) => (
        <PlaceButton key={p.id} place={p} active={path === p.path} onClick={() => onGo(p.path)} />
      ))}
      <button className={`place${path === NETWORK || (path && splitUnc(path)) ? ' active' : ''}`} data-menu="network" onClick={() => onGo(NETWORK)}>
        <Network size={16} />
        <span className="place-name">Network</span>
      </button>
      <button className={`place${path === RECYCLE ? ' active' : ''}`} data-drop={RECYCLE} data-name="Recycle Bin" onClick={() => onGo(RECYCLE)} title="Recycle Bin · drop items here to delete them">
        <Trash2 size={16} />
        <span className="place-name">Recycle Bin</span>
      </button>
      {Object.keys(counts).length > 0 && <div className="sidebar-divider" />}
      {TAGS.filter((t) => counts[t.id]).map((t) => (
        <button key={t.id} className={`place${path === TAG_PREFIX + t.id ? ' active' : ''}`} data-drop={TAG_PREFIX + t.id} data-name={t.name} onClick={() => onGo(TAG_PREFIX + t.id)} title={`Everything tagged ${t.name} · drop items here to tag them`}>
          <span className="tag-dot big" style={{ background: t.color }} />
          <span className="place-name">{t.name}</span>
          <span className="place-count">{counts[t.id]}</span>
        </button>
      ))}
    </aside>
  )
}

function useForwardedKeys(): void {
  // Esc / Alt+Left pressed inside the PDF viewer's frame come back from the main process.
  useEffect(() => window.facet.onForwardedKey((k) => window.dispatchEvent(new KeyboardEvent('keydown', { ...k, bubbles: true, cancelable: true }))), [])
  // Windows takes half a minute to find computers: start early, so Network is ready when it's opened.
  useEffect(() => {
    const t = setTimeout(() => void window.facet.network.info(true).catch(() => undefined), 4000)
    return () => clearTimeout(t)
  }, [])
}

function ZyveraWindow() {
  const [clipboard, setClipboard] = useState<Clipboard>(null)
  useForwardedKeys()
  return (
    <Pane zyvera slot="z" initialPath={null} visible active split={false} side={0} other={null} nav={null} reload={0} showJobs clipboard={clipboard} setClipboard={setClipboard} />
  )
}

function VexaWindow() {
  const launchFiles = useStore((s) => s.launch.files)
  const [layout, setLayout] = useState<Layout>(() => initialLayout(launchFiles[0]))
  const [info, setInfo] = useState<Record<string, PaneInfo>>({})
  const [places, setPlaces] = useState<Place[]>([])
  const [clipboard, setClipboard] = useState<Clipboard>(null)
  const [navs, setNavs] = useState<Record<string, { path: string; n: number }>>({})
  const [reloads, setReloads] = useState<Record<string, number>>({})
  const [tabMenu, setTabMenu] = useState<{ side: 0 | 1; id: string; x: number; y: number } | null>(null)
  const [placeMenu, setPlaceMenu] = useState<{ x: number; y: number; path: string; place: Place | null } | null>(null)
  const [placeProps, setPlaceProps] = useState<string | null>(null)
  const [emptyBin, setEmptyBin] = useState(false)
  const [toolReqs, setToolReqs] = useState<Record<string, { kind: 'usage' | 'dups'; root: string; n: number }>>({})
  const [searchReqs, setSearchReqs] = useState<Record<string, { search: SavedSearch; n: number }>>({})
  const runSearch = (search: SavedSearch): void => setSearchReqs((r) => ({ ...r, [activeId]: { search, n: (r[activeId]?.n ?? 0) + 1 } }))
  const askTool = (kind: 'usage' | 'dups', root: string): void => setToolReqs((r) => ({ ...r, [activeId]: { kind, root, n: (r[activeId]?.n ?? 0) + 1 } }))
  useForwardedKeys()

  const { sides, split, focus } = layout
  const shown: (0 | 1)[] = split ? [0, 1] : [0]
  const activeId = sides[focus].active
  const activePath = info[activeId]?.path ?? null

  useEffect(() => {
    window.facet.fs.places().then(setPlaces)
  }, [activePath === THIS_PC])

  // Remember the tabs (their folders) for next time.
  useEffect(() => {
    const save = {
      sides: sides.map((s) => ({ tabs: s.tabs.map((t) => info[t.id]?.path ?? t.path ?? ''), active: s.tabs.findIndex((t) => t.id === s.active) })),
      split,
      focus
    }
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(save))
  }, [sides, split, focus, info])

  const goTo = useCallback((tabId: string, path: string) => setNavs((n) => ({ ...n, [tabId]: { path, n: (n[tabId]?.n ?? 0) + 1 } })), [])

  const update = (fn: (l: Layout) => Layout): void => setLayout(fn)
  const openTab = useCallback((side: 0 | 1, path: string | null, at?: string): void => {
    const t = newTab(path)
    setLayout((l) => {
      const s = l.sides[side]
      const i = at ? s.tabs.findIndex((x) => x.id === at) + 1 : s.tabs.length
      const tabs = [...s.tabs.slice(0, i), t, ...s.tabs.slice(i)]
      const sidesNext = [...l.sides] as [Side, Side]
      sidesNext[side] = { tabs, active: t.id }
      return { ...l, sides: sidesNext, focus: side }
    })
  }, [])
  const closeTab = (side: 0 | 1, id: string): void =>
    update((l) => {
      const s = l.sides[side]
      if (s.tabs.length === 1) {
        // The last tab of the right pane closes the split; the left pane always keeps one.
        return side === 1 ? { ...l, split: false, focus: 0, sides: [l.sides[0], freshSide(null)] } : l
      }
      const i = s.tabs.findIndex((t) => t.id === id)
      const tabs = s.tabs.filter((t) => t.id !== id)
      const active = s.active === id ? tabs[Math.min(i, tabs.length - 1)].id : s.active
      const sidesNext = [...l.sides] as [Side, Side]
      sidesNext[side] = { tabs, active }
      return { ...l, sides: sidesNext }
    })
  const selectTab = (side: 0 | 1, id: string): void =>
    update((l) => {
      const sidesNext = [...l.sides] as [Side, Side]
      sidesNext[side] = { ...l.sides[side], active: id }
      return { ...l, sides: sidesNext, focus: side }
    })
  const cycle = (step: 1 | -1): void => {
    const s = sides[focus]
    const i = s.tabs.findIndex((t) => t.id === s.active)
    selectTab(focus, s.tabs[(i + step + s.tabs.length) % s.tabs.length].id)
  }
  const toggleSplit = (): void =>
    update((l) => {
      if (l.split) return { ...l, split: false, focus: 0 }
      // The new pane starts where the left one is.
      const right = l.sides[1].tabs.length === 1 && !l.sides[1].tabs[0].path ? freshSide(info[l.sides[0].active]?.path ?? null) : l.sides[1]
      return { ...l, split: true, focus: 1, sides: [l.sides[0], right] }
    })
  const moveTabAcross = (side: 0 | 1, id: string): void =>
    update((l) => {
      const from = l.sides[side]
      const tab = from.tabs.find((t) => t.id === id)
      if (!tab) return l
      const to: 0 | 1 = side === 0 ? 1 : 0
      const moved = newTab(info[id]?.path ?? tab.path)
      const sidesNext = [...l.sides] as [Side, Side]
      const rest = from.tabs.filter((t) => t.id !== id)
      sidesNext[side] = rest.length ? { tabs: rest, active: from.active === id ? rest[0].id : from.active } : freshSide(null)
      sidesNext[to] = { tabs: [...l.sides[to].tabs, moved], active: moved.id }
      return { ...l, sides: sidesNext, split: true, focus: to }
    })

  useEffect(() => window.facet.onOpenFiles((files) => files[0] && openTab(focus, files[0])), [focus, openTab])

  useAppKeys((ev) => {
    if (isTyping(ev)) return false
    const k = ev.key.toLowerCase()
    const ctrl = ev.ctrlKey || ev.metaKey
    if (ctrl && !ev.shiftKey && k === 't') openTab(focus, activePath, activeId)
    else if (ctrl && k === 'w') closeTab(focus, activeId)
    else if (ctrl && k === 'tab') cycle(ev.shiftKey ? -1 : 1)
    else if (ctrl && !ev.shiftKey && /^[1-9]$/.test(k)) {
      const t = sides[focus].tabs[Math.min(Number(k), sides[focus].tabs.length) - 1]
      if (t) selectTab(focus, t.id)
    } else if (k === 'f6' && !ctrl && !ev.altKey && !ev.shiftKey) toggleSplit()
    else if (k === 'tab' && !ctrl && !ev.altKey && split) update((l) => ({ ...l, focus: l.focus === 0 ? 1 : 0 }))
    else return false
    return true
  })

  const commands = useMemo<Command[]>(
    () => [
      { id: 'tab-new', label: 'New tab', group: 'Tabs', icon: Plus, shortcut: 'Ctrl T', run: () => openTab(focus, activePath, activeId) },
      { id: 'tab-close', label: 'Close tab', group: 'Tabs', icon: X, shortcut: 'Ctrl W', run: () => closeTab(focus, activeId) },
      { id: 'split', label: split ? 'Close the second pane' : 'Two panes side by side', group: 'View', icon: Columns2, shortcut: 'F6', run: toggleSplit }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focus, activePath, activeId, split]
  )

  // One callback per tab, kept stable so panes don't report again on every render.
  const infoSetters = useRef(new Map<string, (i: PaneInfo) => void>())
  const infoFor = (id: string): ((i: PaneInfo) => void) => {
    let fn = infoSetters.current.get(id)
    if (!fn) {
      fn = (i) => setInfo((all) => (all[id] && all[id].path === i.path && all[id].archive === i.archive && all[id].editable === i.editable ? all : { ...all, [id]: i }))
      infoSetters.current.set(id, fn)
    }
    return fn
  }

  const menuTab = tabMenu ? sides[tabMenu.side].tabs.find((t) => t.id === tabMenu.id) : undefined

  /** The sidebar's right-click menu: open it here or elsewhere, copy its path, Format (drives), Properties. */
  const placeEntries = (p: string, place: Place | null): MenuEntry[] => {
    if (p.startsWith('search:')) {
      const s = savedSearches().find((x) => x.id === p.slice(7))
      if (!s) return []
      return [
        { label: 'Search again', icon: Search, run: () => runSearch(s) },
        { label: 'Open the folder', icon: FolderOpen, run: () => goTo(activeId, s.root) },
        null,
        { label: 'Remove from sidebar', icon: X, run: () => removeSearch(s.id) }
      ]
    }
    const real = p !== THIS_PC && p !== NETWORK && p !== RECYCLE && !isTagPath(p)
    const drive = place?.kind === 'drive'
    const systemDrive = places.find((x) => x.kind === 'home')?.path.slice(0, 2).toUpperCase() ?? 'C:'
    return [
      { label: 'Open', icon: FolderOpen, run: () => goTo(activeId, p) },
      { label: 'Open in new tab', icon: Plus, run: () => openTab(focus, p, activeId) },
      ...(split ? [{ label: 'Open in the other pane', icon: ChevronsRight, run: () => goTo(sides[focus === 0 ? 1 : 0].active, p) }] : []),
      ...(real ? [{ label: 'Open in new window', icon: SquareArrowOutUpRight, run: () => window.facet.openApp('files', [p]) }] : []),
      null,
      ...(real ? [{ label: 'Copy path', icon: Link, run: () => window.facet.fs.copyPath([p]) }] : []),
      ...(real && !place?.remote && !splitUnc(p)
        ? [null, { label: 'Show what takes space', icon: LayoutDashboard, run: () => askTool('usage', p) }, { label: 'Find duplicates', icon: DupIcon, run: () => askTool('dups', p) }]
        : []),
      ...(drive && !place?.remote && p.slice(0, 2).toUpperCase() !== systemDrive
        ? [{ label: 'Format…', icon: HardDrive, run: () => window.facet.fs.shellDialog('format', p) }]
        : []),
      ...(real ? [null, { label: 'Properties', icon: Info, keys: 'Alt Enter', run: () => setPlaceProps(p) }] : []),
      ...(p === RECYCLE ? [null, { label: 'Empty Recycle Bin…', icon: Trash2, danger: true, run: () => setEmptyBin(true) }] : []),
      ...(real && isStarred(p) ? [null, { label: 'Remove from sidebar', icon: StarOff, run: () => toggleStar(p) }] : []),
      ...(isTagPath(p)
        ? [null, { label: 'Remove this tag from everything', icon: X, danger: true, run: () => setTag(taggedWith(p.slice(TAG_PREFIX.length)), null) }]
        : [])
    ]
  }

  return (
    <>
      <TitleBar />
      <TextFieldMenus />
        <ClashHost />
      <main className={`content files${split ? ' files-split' : ''}`}>
        <Sidebar places={places} path={activePath} onGo={(p) => goTo(activeId, p)} onSearch={runSearch} onMenu={(x, y, path, place) => setPlaceMenu({ x, y, path, place })} />
        {placeMenu && (
          <Menu
            x={placeMenu.x}
            y={placeMenu.y}
            label={placeMenu.place?.name ?? tabLabel(placeMenu.path)}
            onClose={() => setPlaceMenu(null)}
            entries={placeEntries(placeMenu.path, placeMenu.place)}
          />
        )}
        {placeProps && <PropertiesDialog paths={[placeProps]} onClose={() => setPlaceProps(null)} onError={() => setPlaceProps(null)} />}
        {emptyBin && (
          <div className="modal-backdrop" onClick={() => setEmptyBin(false)}>
            <EscapeCloses onClose={() => setEmptyBin(false)} />
            <div className="modal" role="alertdialog" aria-label="Empty Recycle Bin" onClick={(e) => e.stopPropagation()}>
              <h3>Empty the Recycle Bin?</h3>
              <p className="setting-hint">Everything in it is deleted for good.</p>
              <div className="modal-actions">
                <button className="btn" autoFocus onClick={() => setEmptyBin(false)}>
                  Cancel
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    setEmptyBin(false)
                    void window.facet.vexa.recycleEmpty().then(recycleChanged)
                  }}
                >
                  Empty Recycle Bin
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="files-sides">
          {shown.map((side) => {
            const data = sides[side]
            const otherSide = side === 0 ? 1 : 0
            const otherInfo = split ? (info[sides[otherSide].active] ?? null) : null
            return (
              <div key={side} className={`files-side${split && focus === side ? ' focused' : ''}`}>
                {data.tabs.length > 1 && (
                <TabRow
                  side={side}
                  data={data}
                  info={info}
                  focused={split && focus === side}
                  split={split}
                  onSelect={(id) => selectTab(side, id)}
                  onClose={(id) => closeTab(side, id)}
                  onNew={() => openTab(side, info[data.active]?.path ?? null, data.active)}
                  onMenu={(id, x, y) => setTabMenu({ side, id, x, y })}
                  onToggleSplit={toggleSplit}
                />
                )}
                {data.tabs.map((t) => (
                  <Pane
                    key={t.id}
                    slot={t.id}
                    initialPath={t.path}
                    visible={t.id === data.active}
                    active={t.id === data.active && focus === side}
                    split={split}
                    side={side}
                    other={t.id === data.active ? otherInfo : null}
                    nav={navs[t.id] ?? null}
                    toolRequest={toolReqs[t.id] ?? null}
                    searchRequest={searchReqs[t.id] ?? null}
                    reload={reloads[t.id] ?? 0}
                    showJobs={t.id === data.active && side === (split ? 1 : 0)}
                    clipboard={clipboard}
                    setClipboard={setClipboard}
                    extraCommands={commands}
                    onInfo={infoFor(t.id)}
                    onActivate={() => focus !== side && update((l) => ({ ...l, focus: side }))}
                    onOpenTab={(p) => openTab(side, p, t.id)}
                    onToggleSplit={data.tabs.length > 1 || (split && side === 0) ? undefined : toggleSplit}
                    onOpenOther={(p) => {
                      if (split) goTo(sides[otherSide].active, p)
                    }}
                    onChangedOther={() => {
                      const id = sides[otherSide].active
                      setReloads((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }))
                    }}
                  />
                ))}
              </div>
            )
          })}
        </div>
        {tabMenu && menuTab && (
          <Menu
            x={tabMenu.x}
            y={tabMenu.y}
            label="Tab"
            onClose={() => setTabMenu(null)}
            entries={[
              { label: 'New tab', icon: Plus, keys: 'Ctrl T', run: () => openTab(tabMenu.side, info[menuTab.id]?.path ?? menuTab.path, menuTab.id) },
              { label: 'Duplicate', icon: Copy, run: () => openTab(tabMenu.side, info[menuTab.id]?.path ?? menuTab.path, menuTab.id) },
              { label: split ? 'Move to the other pane' : 'Open in a second pane', icon: Columns2, run: () => moveTabAcross(tabMenu.side, menuTab.id) },
              null,
              sides[tabMenu.side].tabs.length > 1
                ? {
                    label: 'Close other tabs',
                    icon: X,
                    run: () =>
                      update((l) => {
                        const sidesNext = [...l.sides] as [Side, Side]
                        sidesNext[tabMenu.side] = { tabs: [menuTab], active: menuTab.id }
                        return { ...l, sides: sidesNext }
                      })
                  }
                : null,
              { label: 'Close tab', icon: X, keys: 'Ctrl W', run: () => closeTab(tabMenu.side, menuTab.id) }
            ]}
          />
        )}
      </main>
    </>
  )
}

/** Vexa (folders, two panes with tabs) or Zyvera (one archive). */
export default function FilesApp({ zyvera = false }: { zyvera?: boolean } = {}) {
  return zyvera ? <ZyveraWindow /> : <VexaWindow />
}
