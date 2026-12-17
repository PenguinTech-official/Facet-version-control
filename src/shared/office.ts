import type { FileEntry } from './fs'

/** Office files Vexa can preview and search inside (the Office 2007+ and OpenDocument text formats). */
export const OFFICE_EXTS = ['docx', 'docm', 'xlsx', 'xlsm', 'pptx', 'pptm', 'odt'] as const
export const FONT_EXTS = ['ttf', 'otf', 'woff', 'woff2']

export type OfficePreview =
  | { kind: 'doc'; blocks: { style: 'title' | 'h1' | 'h2' | 'h3' | 'p' | 'li'; text: string }[]; pages?: number; truncated: boolean }
  | { kind: 'sheet'; sheets: string[]; sheet: number; rows: string[][]; truncated: boolean }
  | { kind: 'slides'; slides: { title: string; lines: string[] }[]; truncated: boolean }
  | { kind: 'error'; error: string }

/** One file whose text matches a search inside files. */
export interface ContentHit {
  entry: FileEntry
  /** 1-based line (for slides and sheets: where the text is, e.g. "Slide 3"). */
  where: string
  /** The text around the first match, and where the match starts in it. */
  snippet: string
  at: number
  /** Matches in the file (counted up to 999). */
  count: number
}

export type ContentEvent =
  | { id: number; kind: 'hits'; hits: ContentHit[]; scanned: number }
  | { id: number; kind: 'done'; total: number; scanned: number; ms: number; limited: boolean }
  | { id: number; kind: 'error'; error: string }

export interface ContentRequest {
  id: number
  /** The tab searching (one search per tab). */
  slot: string
  root: string
  query: string
  hidden: boolean
}

export const OFFICE_IPC = {
  preview: 'office:preview',
  contentStart: 'content:start',
  contentCancel: 'content:cancel',
  contentEvent: 'content:event'
} as const
