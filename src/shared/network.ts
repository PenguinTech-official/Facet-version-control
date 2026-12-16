/** Vexa's Network page: mapped drives, computers and saved network locations (shared with the main process). */

export interface NetDrive {
  /** "Z:" */
  letter: string
  /** "\\nas\media" */
  remote: string
  /** False when the computer can't be reached right now (Windows shows a red X). */
  online: boolean
  free?: number
  total?: number
}

export interface NetPlace {
  /** "NAS" or "media on NAS" */
  name: string
  /** "\\NAS" or "\\NAS\media" */
  path: string
  /** found: Windows' network discovery; saved: added in Vexa or visited; shortcut: Explorer's "Add a network location". */
  source: 'found' | 'saved' | 'shortcut'
}

export interface NetworkInfo {
  drives: NetDrive[]
  /** Computers (\\name) */
  computers: NetPlace[]
  /** Shared folders and other locations (\\name\share, ftp://...) */
  locations: NetPlace[]
  /** Windows is still looking for computers (it can take half a minute). */
  searching: boolean
}

export interface MapOptions {
  /** Map again every time you sign in. */
  persistent: boolean
  /** Other sign-in details for that computer. */
  user?: string
  password?: string
}

export const NET_IPC = {
  info: 'net:info',
  /** Sent when Windows' network discovery finishes (NetworkInfo). */
  changed: 'net:changed',
  map: 'net:map',
  disconnect: 'net:disconnect',
  freeLetters: 'net:free-letters',
  save: 'net:save',
  forget: 'net:forget'
} as const

/** "\\server" or "\\server\share\…" → its parts; null for other paths. */
export function splitUnc(p: string): { server: string; share?: string } | null {
  const m = /^\\\\([^\\/]+)(?:[\\/]+([^\\/]+))?/.exec(p)
  return m ? { server: m[1], share: m[2] } : null
}

/** The network page's own path in Vexa (like '' for This PC). */
export const NETWORK = 'network:'
