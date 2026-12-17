import { ipcMain, type WebContents } from 'electron'
import { open, opendir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isHiddenName, type FileEntry } from '@shared/fs'
import { OFFICE_EXTS, OFFICE_IPC, type ContentEvent, type ContentHit } from '@shared/office'
import { TEXT_EXTS } from '@shared/media'
import { entryOf } from './fs'
import { officeText } from './office'

/**
 * Vexa's search inside files: walks the folder and reads text, code and Office files for the words typed.
 * Binary files, files over 8 MB (64 MB for Office files), node_modules and .git are skipped. One search per tab.
 */

const MAX_TEXT = 8 * 1024 * 1024
const MAX_OFFICE = 64 * 1024 * 1024
const MAX_HITS = 500
const MAX_FILES = 200_000
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '$recycle.bin', 'system volume information'])
const TEXT = new Set([...TEXT_EXTS, 'rtf', 'srt', 'vtt', 'nfo', 'svg', 'reg', 'inf'])
const OFFICE = new Set<string>(OFFICE_EXTS)

const running = new Map<string, { cancelled: boolean }>()

function snippetOf(text: string, idx: number, qLen: number): { snippet: string; at: number } {
  const lineStart = text.lastIndexOf('\n', idx) + 1
  let lineEnd = text.indexOf('\n', idx)
  if (lineEnd < 0) lineEnd = text.length
  let a = lineStart
  let b = lineEnd
  // Long lines: about 50 characters before the match and 70 after.
  if (idx - a > 50) a = idx - 50
  if (b - (idx + qLen) > 70) b = idx + qLen + 70
  const raw = text.slice(a, b)
  const lead = raw.length - raw.trimStart().length
  const snippet = (a > lineStart ? '…' : '') + raw.trim().replace(/\s+/g, ' ') + (b < lineEnd ? '…' : '')
  // Where the match is in the cleaned-up snippet (spaces were squeezed: find it again).
  const at = snippet.toLowerCase().indexOf(text.slice(idx, idx + qLen).toLowerCase().replace(/\s+/g, ' '))
  return { snippet, at: at < 0 ? Math.max(0, idx - a - lead) : at }
}

function countOf(hay: string, q: string): number {
  let n = 0
  for (let i = hay.indexOf(q); i >= 0 && n < 999; i = hay.indexOf(q, i + q.length)) n++
  return n
}

async function readText(path: string): Promise<string | null> {
  const fh = await open(path, 'r')
  try {
    const { size } = await fh.stat()
    if (size > MAX_TEXT) return null
    const buf = Buffer.alloc(size)
    await fh.read(buf, 0, size, 0)
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
    // A NUL byte early on: a binary file with a text-looking name.
    if (buf.subarray(0, 8000).includes(0)) return null
    return buf.toString('utf8')
  } finally {
    await fh.close()
  }
}

async function searchFile(path: string, q: string): Promise<Omit<ContentHit, 'entry'> | null> {
  const ext = extname(path).slice(1).toLowerCase()
  if (OFFICE.has(ext)) {
    if ((await stat(path)).size > MAX_OFFICE) return null
    const parts = await officeText(path)
    let count = 0
    let first: Omit<ContentHit, 'entry'> | null = null
    for (const [where, text] of parts) {
      const lower = text.toLowerCase()
      const idx = lower.indexOf(q)
      if (idx < 0) continue
      count += countOf(lower, q)
      if (!first) first = { where, ...snippetOf(text, idx, q.length), count: 0 }
    }
    return first && { ...first, count: Math.min(count, 999) }
  }
  if (!TEXT.has(ext) && ext !== '') return null
  const text = await readText(path)
  if (!text) return null
  const lower = text.toLowerCase()
  const idx = lower.indexOf(q)
  if (idx < 0) return null
  const line = (text.slice(0, idx).match(/\n/g)?.length ?? 0) + 1
  return { where: `Line ${line}`, ...snippetOf(text, idx, q.length), count: countOf(lower, q) }
}

async function run(sender: WebContents, slot: string, id: number, root: string, query: string, hidden: boolean): Promise<void> {
  const key = `${sender.id}:${slot}`
  running.get(key) && (running.get(key)!.cancelled = true)
  const token = { cancelled: false }
  running.set(key, token)
  const send = (e: ContentEvent): void => {
    if (!token.cancelled && !sender.isDestroyed()) sender.send(OFFICE_IPC.contentEvent, e)
  }
  const started = Date.now()
  const q = query.toLowerCase()
  let scanned = 0
  let total = 0
  let pending: ContentHit[] = []
  let lastSend = Date.now()
  const flush = (): void => {
    if (!pending.length) return
    send({ id, kind: 'hits', hits: pending, scanned })
    pending = []
    lastSend = Date.now()
  }

  const files: string[] = []
  const dirs = [root]
  // Walk and read side by side: read a batch of files whenever enough are queued.
  const readBatch = async (batch: string[]): Promise<void> => {
    await Promise.all(
      batch.map(async (p) => {
        if (token.cancelled || total >= MAX_HITS) return
        try {
          const hit = await searchFile(p, q)
          scanned++
          if (!hit || total >= MAX_HITS) return
          const dir = p.slice(0, p.lastIndexOf('\\'))
          const entry: FileEntry | null = await entryOf(dir, p.slice(dir.length + 1), false)
          if (!entry) return
          total++
          pending.push({ entry, ...hit })
          if (Date.now() - lastSend > 150) flush()
        } catch {
          scanned++ // locked or unreadable: skip it
        }
      })
    )
  }
  try {
    let seen = 0
    while (dirs.length && !token.cancelled && total < MAX_HITS && seen < MAX_FILES) {
      const dir = dirs.shift()!
      let handle
      try {
        handle = await opendir(dir)
      } catch {
        continue
      }
      for await (const d of handle) {
        if (token.cancelled) break
        if (!hidden && isHiddenName(d.name)) continue
        const full = join(dir, d.name)
        if (d.isDirectory()) {
          if (!SKIP_DIRS.has(d.name.toLowerCase())) dirs.push(full)
        } else if (d.isFile()) {
          seen++
          const ext = extname(d.name).slice(1).toLowerCase()
          if (TEXT.has(ext) || OFFICE.has(ext) || ext === '') files.push(full)
        }
        if (files.length >= 16) await readBatch(files.splice(0, files.length))
      }
    }
    if (!token.cancelled) await readBatch(files.splice(0, files.length))
    flush()
    send({ id, kind: 'done', total, scanned, ms: Date.now() - started, limited: total >= MAX_HITS || seen >= MAX_FILES })
  } catch (e) {
    send({ id, kind: 'error', error: e instanceof Error ? e.message : String(e) })
  } finally {
    if (running.get(key) === token) running.delete(key)
  }
}

export function setupContentSearch(): void {
  ipcMain.on(OFFICE_IPC.contentStart, (e, req: unknown) => {
    const r = req as { id?: unknown; slot?: unknown; root?: unknown; query?: unknown; hidden?: unknown }
    if (typeof r?.id !== 'number' || typeof r.root !== 'string' || !r.root || r.root.length > 4096 || typeof r.query !== 'string') return
    const query = r.query.trim().slice(0, 200)
    if (!query) return
    const slot = typeof r.slot === 'string' && r.slot.length < 64 ? r.slot : ''
    void run(e.sender, slot, r.id, r.root, query, r.hidden === true)
  })
  ipcMain.on(OFFICE_IPC.contentCancel, (e, slot: unknown) => {
    const t = running.get(`${e.sender.id}:${typeof slot === 'string' ? slot : ''}`)
    if (t) t.cancelled = true
  })
}
