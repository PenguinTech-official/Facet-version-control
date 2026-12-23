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

export interface ListResult {
  path: string
  entries: FileEntry[]
  /** Set when the folder couldn't be read (no permission, gone, ...). */
  error?: string
  /** Set when the folder is inside an archive: the archive file's path. */
  archive?: string
  /** Inside an archive Zyvera can change (ZIP, 7z, TAR, WIM); other archives are read-only. */
  editable?: boolean
  /** The archive needs a password before it can be listed (window.facet.archive.unlock). */
  needsPassword?: boolean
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

export const FS_IPC = {
  list: 'fs:list',
  open: 'fs:open',
  showInFolder: 'fs:show-in-folder',
  trash: 'fs:trash',
  rename: 'fs:rename',
  mkdir: 'fs:mkdir',
  newFile: 'fs:new-file',
  stat: 'fs:stat',
  pickFiles: 'fs:pick-files',
  startDrag: 'fs:start-drag',
  copyPath: 'fs:copy-path',
  exists: 'fs:exists',
  openWith: 'fs:open-with',
  deleteForever: 'fs:delete-forever'
} as const

const SYSTEM_HIDDEN = new Set(['desktop.ini', 'thumbs.db', '$recycle.bin', 'system volume information', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp', 'ntuser.dat'])

/**
 * Node can't read Windows' hidden attribute, so the folders Windows hides in every profile are listed here
 * (AppData and the old junctions like "My Documents" that only exist for old programs).
 */
const WINDOWS_HIDDEN = new Set(['appdata', 'application data', 'cookies', 'local settings', 'my documents', 'nethood', 'printhood', 'recent', 'sendto', 'start menu', 'templates', 'my music', 'my pictures', 'my videos', 'programdata', 'recovery', 'config.msi', 'documents and settings', 'msocache', 'perflogs'])

/** Files and folders that count as hidden (dot files and Windows' system files). */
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
