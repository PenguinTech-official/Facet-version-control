import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import type { OfficePreview } from '@shared/office'

/**
 * Reads Word, Excel and PowerPoint (2007+) and OpenDocument text files for Vexa's previews and its search inside
 * files. They're ZIP folders of XML: a small ZIP reader and some careful text extraction are enough for a preview,
 * so no Office library is needed. Pictures, charts and formatting are left out; the text and the structure stay.
 */

const MAX_FILE = 64 * 1024 * 1024
const MAX_PART = 32 * 1024 * 1024

/** The files inside a ZIP, read on demand. */
function openZip(buf: Buffer): Map<string, () => Buffer> {
  const parts = new Map<string, () => Buffer>()
  // The end-of-central-directory record is in the last 64 KB.
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error("This file isn't a valid Office document.")
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    parts.set(name, () => {
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error('Damaged document.')
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + size)
      if (method === 0) return data
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_PART })
      throw new Error('This document is compressed in a way Vexa can’t read.')
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return parts
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[e] ?? m
  })

const xml = (parts: Map<string, () => Buffer>, name: string): string | null => {
  const get = parts.get(name)
  return get ? get().toString('utf8') : null
}

/** The text runs of an element, in order (w:t, a:t, t), with tabs and line breaks. */
function runs(x: string, tag: string): string {
  let out = ''
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>|<(?:w:tab|a:tab|text:tab)\\b[^>]*/>|<(?:w:br|a:br|text:line-break)\\b[^>]*/>`, 'g')
  for (const m of x.matchAll(re)) out += m[1] !== undefined ? decode(m[1]) : m[0].includes('br') ? '\n' : '\t'
  return out
}

/** Paths in a relationships file: id → target, relative to base. */
function rels(x: string | null, base: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const m of (x ?? '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1]
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1]
    if (id && target) map.set(id, target.startsWith('/') ? target.slice(1) : base + target)
  }
  return map
}

type Doc = Extract<OfficePreview, { kind: 'doc' }>

function docx(parts: Map<string, () => Buffer>, maxBlocks: number): Doc {
  const body = xml(parts, 'word/document.xml')
  if (!body) throw new Error('This document has no text.')
  const blocks: Doc['blocks'] = []
  let truncated = false
  for (const m of body.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const p = m[1] ?? ''
    const text = runs(p, 'w:t').trim()
    if (!text) continue
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1]?.toLowerCase() ?? ''
    const kind: Doc['blocks'][number]['style'] =
      style === 'title' ? 'title' : /heading1$|^heading1|^berschrift1/.test(style) ? 'h1' : /heading2/.test(style) ? 'h2' : /heading[3-9]/.test(style) ? 'h3' : /<w:numPr>/.test(p) || /list/.test(style) ? 'li' : 'p'
    if (blocks.length >= maxBlocks) {
      truncated = true
      break
    }
    blocks.push({ style: kind, text })
  }
  const pages = Number(/<Pages>(\d+)<\/Pages>/.exec(xml(parts, 'docProps/app.xml') ?? '')?.[1]) || undefined
  return { kind: 'doc', blocks, pages, truncated }
}

function odt(parts: Map<string, () => Buffer>, maxBlocks: number): Doc {
  const body = xml(parts, 'content.xml')
  if (!body) throw new Error('This document has no text.')
  const blocks: Doc['blocks'] = []
  let truncated = false
  for (const m of body.matchAll(/<text:(h|p)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text:\1>)/g)) {
    const text = decode((m[3] ?? '').replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<[^>]+>/g, '')).trim()
    if (!text) continue
    const level = Number(/text:outline-level="(\d)"/.exec(m[2])?.[1] ?? 0)
    if (blocks.length >= maxBlocks) {
      truncated = true
      break
    }
    blocks.push({ style: m[1] === 'h' ? (level <= 1 ? 'h1' : level === 2 ? 'h2' : 'h3') : 'p', text })
  }
  return { kind: 'doc', blocks, truncated }
}

const colIndex = (ref: string): number => {
  let n = 0
  for (const ch of /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? 'A') n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function xlsx(parts: Map<string, () => Buffer>, sheetIndex: number, maxRows: number, maxCols: number): Extract<OfficePreview, { kind: 'sheet' }> {
  const book = xml(parts, 'xl/workbook.xml')
  if (!book) throw new Error('This workbook has no sheets.')
  const targets = rels(xml(parts, 'xl/_rels/workbook.xml.rels'), 'xl/')
  const sheets = [...book.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: decode(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? 'Sheet'),
    path: targets.get(/\br:id="([^"]+)"/.exec(m[0])?.[1] ?? '') ?? ''
  }))
  if (!sheets.length) throw new Error('This workbook has no sheets.')
  const i = Math.min(Math.max(0, sheetIndex), sheets.length - 1)
  const shared = [...(xml(parts, 'xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1], 't'))
  const sheet = xml(parts, sheets[i].path) ?? ''
  const rows: string[][] = []
  let truncated = false
  for (const r of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = Number(/\br="(\d+)"/.exec(r[1])?.[1] ?? rows.length + 1) - 1
    if (rowNo >= maxRows) {
      truncated = true
      break
    }
    const row: string[] = []
    for (const c of (r[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const col = colIndex(/\br="([A-Z]+)/i.exec(c[1])?.[1] ?? '')
      if (col >= maxCols) {
        truncated = true
        continue
      }
      const type = /\bt="(\w+)"/.exec(c[1])?.[1]
      const v = /<v>([^<]*)<\/v>/.exec(c[2] ?? '')?.[1]
      const value = type === 's' ? (shared[Number(v)] ?? '') : type === 'inlineStr' ? runs(c[2] ?? '', 't') : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : decode(v ?? '')
      row[col] = value
    }
    while (rows.length < rowNo) rows.push([])
    rows[rowNo] = Array.from(row, (x) => x ?? '')
  }
  return { kind: 'sheet', sheets: sheets.map((s) => s.name), sheet: i, rows, truncated }
}

function pptx(parts: Map<string, () => Buffer>, maxSlides: number): Extract<OfficePreview, { kind: 'slides' }> {
  const pres = xml(parts, 'ppt/presentation.xml')
  if (!pres) throw new Error('This presentation has no slides.')
  const targets = rels(xml(parts, 'ppt/_rels/presentation.xml.rels'), 'ppt/')
  const ids = [...pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].map((m) => targets.get(m[1])).filter((x): x is string => !!x)
  const slides: { title: string; lines: string[] }[] = []
  for (const path of ids.slice(0, maxSlides)) {
    const s = xml(parts, path) ?? ''
    let title = ''
    const lines: string[] = []
    for (const sp of s.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
      const isTitle = /<p:ph\b[^>]*type="(title|ctrTitle)"/.test(sp[1])
      for (const para of sp[1].matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)) {
        const text = runs(para[1], 'a:t').trim()
        if (!text) continue
        if (isTitle && !title) title = text
        else lines.push(text)
      }
    }
    slides.push({ title, lines: lines.slice(0, 40) })
  }
  return { kind: 'slides', slides, truncated: ids.length > maxSlides }
}

async function load(path: string): Promise<Map<string, () => Buffer>> {
  const s = await stat(path)
  if (s.size > MAX_FILE) throw new Error('This file is too big to preview.')
  return openZip(await readFile(path))
}

const ext = (p: string): string => extname(p).slice(1).toLowerCase()

export async function officePreview(path: string, sheet = 0): Promise<OfficePreview> {
  try {
    const x = ext(path)
    const parts = await load(path)
    if (x === 'docx' || x === 'docm') return docx(parts, 800)
    if (x === 'odt') return odt(parts, 800)
    if (x === 'xlsx' || x === 'xlsm') return xlsx(parts, sheet, 300, 40)
    if (x === 'pptx' || x === 'pptm') return pptx(parts, 300)
    return { kind: 'error', error: 'Vexa can’t preview this kind of file.' }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { kind: 'error', error: /password|encrypt/i.test(msg) || msg.includes('valid Office') ? 'This document is protected or damaged, so it can’t be previewed.' : msg }
  }
}

/** All the text of an Office file, for searching inside it: [where, text] pairs (a page, a slide, a sheet). */
export async function officeText(path: string): Promise<[string, string][]> {
  const x = ext(path)
  const parts = await load(path)
  if (x === 'docx' || x === 'docm' || x === 'odt') {
    const d = x === 'odt' ? odt(parts, 20_000) : docx(parts, 20_000)
    return d.blocks.map((b, i) => [`Paragraph ${i + 1}`, b.text])
  }
  if (x === 'pptx' || x === 'pptm') return pptx(parts, 1000).slides.map((s, i) => [`Slide ${i + 1}`, [s.title, ...s.lines].join('\n')])
  if (x === 'xlsx' || x === 'xlsm') {
    const first = xlsx(parts, 0, 5000, 100)
    const out: [string, string][] = []
    for (let i = 0; i < first.sheets.length && i < 20; i++) {
      const sh = i === 0 ? first : xlsx(parts, i, 5000, 100)
      sh.rows.forEach((r, n) => r.some(Boolean) && out.push([`${first.sheets[i]}, row ${n + 1}`, r.join('\t')]))
    }
    return out
  }
  return []
}
