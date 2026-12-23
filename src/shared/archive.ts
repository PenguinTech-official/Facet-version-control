/** Archives (ZIP, 7z, RAR, TAR, ...) for Zyvera: shared between the main process and the UI. */

/**
 * Files Zyvera opens like folders. 7-Zip reads many more, but these are the ones people mean by
 * "an archive" (an .exe, .msi or .docx is technically one too, but should open normally).
 */
export const ARCHIVE_EXTS = [
  'zip', 'zipx', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'zst', 'tzst', 'lzma', 'z', 'taz',
  'iso', 'cab', 'jar', 'wim', 'swm', 'esd', 'lzh', 'lha', 'arj', 'cpio', 'rpm', 'deb', 'xar', 'dmg',
  'vhd', 'vhdx', 'vmdk', 'vdi', 'qcow2', 'squashfs',
  '001' // split archives: x.7z.001, x.zip.001
]

/** .tar.gz and friends: a compressed file that holds one .tar. Zyvera shows the files inside the .tar directly. */
export const COMPOUND_TAR = /\.(tar\.(gz|bz2|xz|zst|lzma|z)|tgz|tbz2?|txz|tzst|taz)$/i

/** Archives Zyvera can change (add, delete, rename, new folder). 7-Zip can't write RAR, ISO and the rest. */
export const EDITABLE_EXTS = ['zip', '7z', 'tar', 'wim']

export function isArchiveName(name: string): boolean {
  const i = name.lastIndexOf('.')
  return i > 0 && ARCHIVE_EXTS.includes(name.slice(i + 1).toLowerCase())
}

/** Formats Zyvera can create. */
export type ArchiveFormat = 'zip' | '7z' | 'rar' | 'tar' | 'tar.gz' | 'tar.xz' | 'tar.bz2' | 'gz' | 'xz' | 'bz2'

export interface FormatInfo {
  id: ArchiveFormat
  label: string
  hint: string
  /** Can be protected with a password. */
  password: boolean
  /** Can hide file names too (7z only). */
  encryptNames: boolean
  /** Has compression levels. */
  levels: boolean
  /** Can be split into volumes. */
  volumes: boolean
  /** Holds one file only (gz, xz, bz2). */
  single: boolean
  /** Made by WinRAR: offered only when it's installed. */
  winrar?: boolean
}

export const FORMATS: FormatInfo[] = [
  { id: 'zip', label: 'ZIP', hint: 'Opens everywhere', password: true, encryptNames: false, levels: true, volumes: true, single: false },
  { id: '7z', label: '7z', hint: 'Smallest files', password: true, encryptNames: true, levels: true, volumes: true, single: false },
  { id: 'rar', label: 'RAR', hint: 'Made with WinRAR', password: true, encryptNames: true, levels: true, volumes: true, single: false, winrar: true },
  { id: 'tar', label: 'TAR', hint: 'No compression, keeps Linux permissions', password: false, encryptNames: false, levels: false, volumes: false, single: false },
  { id: 'tar.gz', label: 'TAR.GZ', hint: 'Common on Linux', password: false, encryptNames: false, levels: true, volumes: false, single: false },
  { id: 'tar.xz', label: 'TAR.XZ', hint: 'Smaller than .tar.gz, slower', password: false, encryptNames: false, levels: true, volumes: false, single: false },
  { id: 'tar.bz2', label: 'TAR.BZ2', hint: 'Older Linux format', password: false, encryptNames: false, levels: true, volumes: false, single: false },
  { id: 'gz', label: 'GZ', hint: 'One file', password: false, encryptNames: false, levels: true, volumes: false, single: true },
  { id: 'xz', label: 'XZ', hint: 'One file', password: false, encryptNames: false, levels: true, volumes: false, single: true },
  { id: 'bz2', label: 'BZ2', hint: 'One file', password: false, encryptNames: false, levels: true, volumes: false, single: true }
]

export const LEVELS: { value: number; label: string }[] = [
  { value: 0, label: 'Store (no compression)' },
  { value: 1, label: 'Fastest' },
  { value: 3, label: 'Fast' },
  { value: 5, label: 'Normal' },
  { value: 7, label: 'Maximum' },
  { value: 9, label: 'Ultra' }
]

export interface CreateOptions {
  /** File name, with or without the extension. */
  name: string
  /** Folder to save in; default: the folder the items are in. */
  dir?: string
  format: ArchiveFormat
  /** 0 (store) to 9 (ultra). */
  level: number
  password?: string
  /** 7z and RAR: hide the file names too, so the archive can't even be listed without the password. */
  encryptNames?: boolean
  /** Split into parts of this many bytes (ZIP, 7z and RAR). */
  volumeSize?: number
  rar?: RarOptions
}

/** Options only RAR has. */
export interface RarOptions {
  /** Extra data that lets WinRAR repair small damage. */
  recovery?: boolean
  /** One compressed stream: smaller, but slower to change or extract one file from. */
  solid?: boolean
  /** Can't be changed afterwards. */
  lock?: boolean
  /** The old RAR 4 format, for very old programs. */
  rar4?: boolean
}

/** Progress of the archive job running in this window; null when there is none. */
export interface ArchiveProgress {
  /** "Extracting", "Compressing", "Opening", "Adding", "Testing" */
  label: string
  /** 0–100, or -1 while 7-Zip hasn't said yet. */
  percent: number
}

export const ARCHIVE_IPC = {
  extract: 'archive:extract',
  extractAll: 'archive:extract-all',
  open: 'archive:open',
  create: 'archive:create',
  add: 'archive:add',
  remove: 'archive:remove',
  rename: 'archive:rename',
  mkdir: 'archive:mkdir',
  test: 'archive:test',
  unlock: 'archive:unlock',
  cancel: 'archive:cancel',
  /** Programs Zyvera can use: { winrar: true } when WinRAR is installed. */
  tools: 'archive:tools',
  progress: 'archive:progress'
} as const
