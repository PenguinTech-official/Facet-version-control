/** Vexa's tools beyond listing and copying: Recycle Bin, clashes, undo, disk usage, duplicates, checksums, icons. */

/** The Recycle Bin page's path in Vexa (like "network:" for the Network page). */
export const RECYCLE = 'recycle:'

export interface RecycledItem {
  /** The $I record that describes it (its id for restore and delete). */
  id: string
  name: string
  /** Where it was deleted from (the full original path). */
  original: string
  /** When it was deleted (ms). */
  deleted: number
  size: number
  isDir: boolean
}

/** What to do with an item whose name is already taken in the destination. */
export type ClashChoice = 'replace' | 'skip' | 'keep'

export interface Clash {
  /** The item being copied or moved. */
  src: string
  /** The item already there. */
  dest: string
  name: string
  isDir: boolean
  srcSize: number
  srcModified: number
  destSize: number
  destModified: number
  /** The one there is a folder and the incoming one a file, or the other way: only Skip or Keep both. */
  mismatch: boolean
}

/** One block of the disk usage treemap. */
export interface UsageNode {
  name: string
  path: string
  size: number
  isDir: boolean
  /** Files inside (folders). */
  files: number
  /** The biggest items inside, biggest first (to a few levels down); the rest are summed into `rest`. */
  children?: UsageNode[]
  /** Size of the smaller items not listed. */
  rest?: number
}

export interface UsageProgress {
  files: number
  bytes: number
  current: string
}

export interface DuplicateGroup {
  size: number
  paths: string[]
}

export interface DuplicateResult {
  groups: DuplicateGroup[]
  /** Files looked at. */
  files: number
  /** Stopped early: too many files. */
  capped: boolean
}

export type HashAlgorithm = 'sha256' | 'sha1' | 'md5'

export const VEXA_IPC = {
  clashes: 'vexa:clashes',
  transfer: 'vexa:transfer',
  moveBack: 'vexa:move-back',
  recycleList: 'vexa:recycle-list',
  recycleRestore: 'vexa:recycle-restore',
  recycleRemove: 'vexa:recycle-remove',
  recycleEmpty: 'vexa:recycle-empty',
  /** Restores the newest Recycle Bin item of each original path (undo of a delete). */
  untrash: 'vexa:untrash',
  usage: 'vexa:usage',
  duplicates: 'vexa:duplicates',
  /** Stops the window's running disk usage or duplicate scan. */
  cancelScan: 'vexa:cancel-scan',
  scanProgress: 'vexa:scan-progress',
  folderSizes: 'vexa:folder-sizes',
  checksum: 'vexa:checksum',
  icons: 'vexa:icons',
  iconInfo: 'vexa:icon-info',
  iconsInFile: 'vexa:icons-in-file',
  setIcon: 'vexa:set-icon',
  readBytes: 'vexa:read-bytes',
  recentFiles: 'vexa:recent-files',
  compare: 'vexa:compare',
  git: 'vexa:git',
  terminal: 'vexa:terminal',
  defaultFolders: 'vexa:default-folders',
  setDefaultFolders: 'vexa:set-default-folders'
} as const

/** One side of a compared item. */
export interface CompareSide {
  size: number
  modified: number
}

/** An item found in either folder, by its path inside them ("photos/a.jpg"). */
export interface CompareRow {
  rel: string
  isDir: boolean
  left?: CompareSide
  right?: CompareSide
  /** same; newer on one side; only on one side; differ = same date, other size (or a file against a folder). */
  status: 'same' | 'newer-left' | 'newer-right' | 'only-left' | 'only-right' | 'differ'
}

export interface CompareResult {
  rows: CompareRow[]
  /** Stopped at the limit (very large folders). */
  more: boolean
}

/** Git state of the files in a folder that's in a repository. */
export interface GitStatus {
  branch: string
  /** Lower-case full path → M modified, A added, D deleted, R renamed, ? untracked, ! ignored, U conflict. */
  files: Record<string, string>
  /** Folders holding changes (lower-case full path). */
  dirs: Record<string, string>
}
