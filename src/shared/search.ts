import type { FileEntry } from './fs'

/**
 * Vexa's search: file and folder names under a folder (or every drive), from an index kept in memory and on disk.
 *
 * Query syntax: words separated by spaces must all be in the name ("tax 2024"); * and ? are wildcards over the
 * whole name ("*.pdf", "IMG_????.jpg"); "quotes" keep a phrase together. Case never matters.
 */

export interface SearchRequest {
  /** Picks out this search's events; a new search from the same window cancels the old one. */
  id: number
  /** Folders to search in (every drive for This PC). */
  roots: string[]
  query: string
  /** Include hidden files, and everything in hidden folders (AppData...). */
  hidden: boolean
  /** Most results to send; the total found is counted beyond it. */
  limit?: number
  /** Which of the window's searches this is (Vexa: one per tab); a new search in the same slot replaces it. */
  slot?: string
}

/** Hits carry no size or dates until 'details' comes (size and modified are 0 until then). */
export type SearchEvent =
  /** More results while folders are still being read for the first time. */
  | { id: number; kind: 'hits'; hits: FileEntry[]; scanned: number }
  /** Progress while reading folders; scanned = names seen so far. */
  | { id: number; kind: 'progress'; scanned: number }
  /**
   * All results, best first: replaces what came before. stale: from a saved index that's being checked again;
   * another 'done' follows when that's finished.
   */
  | { id: number; kind: 'done'; hits: FileEntry[]; total: number; ms: number; indexed: number; stale: boolean }
  /** Sizes and dates for the first results. */
  | { id: number; kind: 'details'; entries: FileEntry[] }
  | { id: number; kind: 'error'; error: string }

export const SEARCH_IPC = {
  start: 'search:start',
  cancel: 'search:cancel',
  event: 'search:event',
  /** Load saved indexes ahead of a search (the search box got focus). */
  warm: 'search:warm'
} as const

export const SEARCH_LIMIT = 5000
