/** File system types shared by the Files app and the main process. */

export interface FileEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  modified: number
  created: number
  ext: string
  hidden: boolean
  isLink: boolean
}

export interface Place {
  id: string
  name: string
  path: string
  kind: 'home' | 'desktop' | 'documents' | 'downloads' | 'pictures' | 'music' | 'videos' | 'drive'
  free?: number
  total?: number
  /** A mapped network drive: the shared folder it shows ("\\nas\media"). */
  remote?: string
}

export interface ListResult {
  path: string
  entries: FileEntry[]
  /** Set when the folder couldn't be read (no permission, gone, ...). */
  error?: string
  /** Set when the folder is inside an archive: the archive file's path. */
  archive?: string
  /** Inside an archive Vexa can change (ZIP, 7z, TAR, WIM); other archives are read-only. */
  editable?: boolean
  /** The archive needs a password before it can be listed (window.facet.archive.unlock). */
  needsPassword?: boolean
  /** A big folder listed quickly: names only, sizes and dates are 0. List again with details for them. */
  partial?: boolean
}

export interface FileStat {
  path: string
  name: string
  isDir: boolean
  size: number
  modified: number
  created: number
  accessed: number
  /** For folders: number of items and total size, computed on request. */
  items?: number
}

/** needsPassword: an archive job failed for lack of (the right) password; unlock it and try again. */
export type OpResult = { ok: true; paths?: string[]; note?: string; pairs?: [string, string][] } | { ok: false; error: string; needsPassword?: string }

/** Everything the Properties dialog shows. */
export interface Properties {
  path: string
  name: string
  isDir: boolean
  /** A drive's root ("C:\\"): with its free and total space. */
  drive?: { total: number; free: number; label: string; remote?: string }
  size: number
  sizeOnDisk: number
  files: number
  folders: number
  /** The folder walk stopped early (a huge tree): the numbers are at least these. */
  partial?: boolean
  created: number
  modified: number
  accessed: number
  readOnly: boolean
  hidden: boolean
  /** A shortcut (.lnk): where it points. */
  target?: string
}

export type ShellDialog = 'format' | 'properties'

export const FS_IPC = {
  list: 'fs:list',
  places: 'fs:places',
  open: 'fs:open',
  trash: 'fs:trash',
  rename: 'fs:rename',
  mkdir: 'fs:mkdir',
  newFile: 'fs:new-file',
  copy: 'fs:copy',
  move: 'fs:move',
  stat: 'fs:stat',
  folderSize: 'fs:folder-size',
  readText: 'fs:read-text',
  watch: 'fs:watch',
  changed: 'fs:changed',
  pickFiles: 'fs:pick-files',
  startDrag: 'fs:start-drag',
  copyPath: 'fs:copy-path',
  parent: 'fs:parent',
  exists: 'fs:exists',
  entries: 'fs:entries',
  openWith: 'fs:open-with',
  deleteForever: 'fs:delete-forever',
  properties: 'fs:properties',
  setAttributes: 'fs:set-attributes',
  shortcut: 'fs:shortcut',
  resolve: 'fs:resolve',
  shellDialog: 'fs:shell-dialog'
} as const

const SYSTEM_HIDDEN = new Set(['desktop.ini', 'thumbs.db', '$recycle.bin', 'system volume information', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp', 'ntuser.dat'])

/**
 * Node can't read Windows' hidden attribute, so the folders Windows hides in every profile are listed here
 * (AppData and the old junctions like "My Documents" that only exist for old programs).
 */
const WINDOWS_HIDDEN = new Set(['appdata', 'application data', 'cookies', 'local settings', 'my documents', 'nethood', 'printhood', 'recent', 'sendto', 'start menu', 'templates', 'my music', 'my pictures', 'my videos', 'programdata', 'recovery', 'config.msi', 'documents and settings', 'msocache', 'perflogs'])

/** Files and folders Vexa hides unless "Show hidden items" is on. */
export function isHiddenName(name: string): boolean {
  const n = name.toLowerCase()
  return name.startsWith('.') || name.startsWith('$') || SYSTEM_HIDDEN.has(n) || WINDOWS_HIDDEN.has(n) || n.startsWith('ntuser.')
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}
