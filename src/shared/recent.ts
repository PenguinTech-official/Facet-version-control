import type { AppId } from './types'

/**
 * Recent items: what you opened in each app (an archive in Zyvera, a PDF in Docura, a project in Devora…), kept in one
 * file every app writes to and the Hub reads. Auralis and Elaris add nothing (no browsing history, no mail).
 */

export interface RecentItem {
  app: AppId
  path: string
  /** When it was opened (ms). */
  at: number
}

/** As the Hub shows it: is it a folder, and is it still there. */
export interface RecentEntry extends RecentItem {
  name: string
  isDir: boolean
}

/** Apps that never add anything. */
export const RECENT_NEVER: readonly AppId[] = ['browser', 'mail', 'hub']

export const RECENT_IPC = {
  add: 'recent:add',
  list: 'recent:list',
  remove: 'recent:remove',
  clear: 'recent:clear'
} as const

export const HUB_IPC = {
  /** Hide the flyout (after opening something, or Esc). */
  hide: 'hub:hide',
  openSettings: 'hub:open-settings',
  /** { shortcut: registered or why not, atLogin: only in the installed app } */
  status: 'hub:status',
  /** Sent to the flyout each time it shows: start fresh. */
  shown: 'hub:shown',
  quit: 'hub:quit'
} as const

export interface HubStatus {
  /** The shortcut, as written on the keyboard. */
  shortcutLabel: string
  /** null: on and working; else why it's not. */
  shortcutError: string | null
  /** Start with Windows works only in the installed app. */
  installed: boolean
}
