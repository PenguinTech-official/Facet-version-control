/** Facet's updates (electron-updater, from the GitHub Releases of the project). */

export type UpdateStatus = 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'dev'

export interface UpdateState {
  status: UpdateStatus
  /** The version running now. */
  current: string
  /** The version on offer (available, downloading, ready). */
  version?: string
  /** What's new, as plain text (from the release's notes). */
  notes?: string
  /** 0–100 while downloading. */
  percent?: number
  error?: string
  /** Show the "update available" prompt (false: skipped or put off, still listed in Settings). */
  prompt?: boolean
  /** When it was last checked (ms). */
  checked?: number
}

export const UPDATE_IPC = {
  state: 'updates:state',
  check: 'updates:check',
  download: 'updates:download',
  install: 'updates:install',
  later: 'updates:later',
  skip: 'updates:skip',
  /** UpdateState, whenever it changes. */
  changed: 'updates:changed'
} as const
