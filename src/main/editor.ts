import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { delimiter, join, relative, sep } from 'node:path'
import type { IPty } from 'node-pty'
import { EDITOR_IPC, IGNORED_DIRS, type Encoding, type Eol, type ReadResult, type SearchFileResult, type SearchMatch, type SearchOptions, type TerminalInfo } from '@shared/editor'
import { getSettings } from './settings'
import { JsonFile } from './jsonFile'
import { addRecent } from './recent'

/** Devora's file, search, watch and terminal services. */

const MAX_OPEN = 50 * 1024 * 1024
const MAX_SEARCH_FILE = 2 * 1024 * 1024
const MAX_LIST = 50_000
const MAX_MATCHES = 10_000

const isPath = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096

// ---------- reading and writing ----------

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

export function decode(buf: Buffer): { text: string; encoding: Encoding } | null {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString('utf8'), encoding: 'utf8bom' }
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le'), encoding: 'utf16le' }
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2))
    swapped.swap16()
    return { text: swapped.toString('utf16le'), encoding: 'utf16be' }
  }
  if (looksBinary(buf)) return null
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf8' }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'latin1' } // old Windows files
  }
}

/** Windows-1252's own characters (0x80-0x9f): Node's "latin1" would write "€" as "¬" and break curly quotes. */
const CP1252 = new Map<number, number>(
  [...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i))].map((c, i) => [c.codePointAt(0)!, 0x80 + i])
)

/** null: the text has characters this encoding can't hold. */
function encode(text: string, encoding: Encoding): Buffer | null {
  switch (encoding) {
    case 'utf8bom':
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
    case 'utf16le':
      return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    case 'utf16be': {
      const b = Buffer.from(text, 'utf16le')
      b.swap16()
      return Buffer.concat([Buffer.from([0xfe, 0xff]), b])
    }
    case 'latin1': {
      const out = Buffer.alloc(text.length)
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        const b = CP1252.get(c) ?? (c < 0x80 || (c >= 0xa0 && c <= 0xff) ? c : -1)
        if (b < 0) return null
        out[i] = b
      }
      return out
    }
    default:
      return Buffer.from(text, 'utf8')
  }
}

async function readText(path: string): Promise<ReadResult> {
  try {
    const st = await stat(path)
    if (st.isDirectory()) return { ok: false, error: 'This is a folder.' }
    if (st.size > MAX_OPEN) return { ok: false, error: 'This file is larger than 50 MB.', tooLarge: true }
    const buf = await readFile(path)
    const decoded = decode(buf)
    if (!decoded) return { ok: false, error: "This looks like a binary file, so it can't be edited as text.", binary: true }
    // The first line break decides; files without one get the platform's.
    const lf = decoded.text.indexOf('\n')
    const eol: Eol = lf < 0 ? (process.platform === 'win32' ? 'CRLF' : 'LF') : decoded.text[lf - 1] === '\r' ? 'CRLF' : 'LF'
    return { ok: true, file: { path, text: decoded.text, encoding: decoded.encoding, eol, mtime: st.mtimeMs } }
  } catch (err) {
    return { ok: false, error: friendly(err) }
  }
}

function friendly(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOENT') return "The file doesn't exist anymore."
  if (code === 'EPERM' || code === 'EACCES') return "You don't have permission to do that with this file."
  if (code === 'EBUSY') return 'Another program is using this file.'
  return (err as Error).message
}

/** encoding in the answer: it was saved as this instead, since the file's own can't hold every character typed. */
async function writeText(path: string, text: string, encoding: Encoding): Promise<{ ok: true; mtime: number; encoding?: Encoding } | { ok: false; error: string }> {
  try {
    const data = encode(text, encoding)
    // Written in place (not replaced), so links, permissions and file identity are kept.
    await writeFile(path, data ?? Buffer.from(text, 'utf8'))
    return { ok: true, mtime: (await stat(path)).mtimeMs, ...(data ? {} : { encoding: 'utf8' as const }) }
  } catch (err) {
    return { ok: false, error: friendly(err) }
  }
}

// ---------- listing and searching ----------

/** Walks a folder breadth-first, skipping folders nobody wants to search (node_modules, .git, ...). */
async function* walk(root: string, limit: number, isCancelled = () => false): AsyncGenerator<string> {
  const queue = [root]
  let count = 0
  while (queue.length && !isCancelled()) {
    const dir = queue.shift()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name) && !(e.name.startsWith('.') && e.name !== '.github' && e.name !== '.vscode')) queue.push(full)
      } else if (e.isFile()) {
        yield full
        if (++count >= limit) return
      }
    }
  }
}

function globToRegex(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*'
        i++
        if (glob[i + 1] === '/') i++
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  // "*.ts" matches at any depth; "src/**" matches from the root.
  return new RegExp(glob.includes('/') ? `^${re}(/.*)?$` : `(^|/)${re}$`, 'i')
}

const globs = (list: string): RegExp[] =>
  list
    .split(',')
    .map((g) => g.trim().replace(/\\/g, '/'))
    .filter(Boolean)
    .map(globToRegex)

const searches = new Map<string, boolean>()

async function search(sender: WebContents, id: string, root: string, opts: SearchOptions): Promise<void> {
  searches.set(id, true)
  const cancelled = (): boolean => !searches.get(id) || sender.isDestroyed()
  let pattern: RegExp
  try {
    const src = opts.regex ? opts.query : opts.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    pattern = new RegExp(opts.wholeWord ? `\\b(?:${src})\\b` : src, opts.caseSensitive ? 'g' : 'gi')
  } catch (err) {
    sender.send(EDITOR_IPC.searchDone, id, { error: `Invalid regular expression: ${(err as Error).message}`, files: 0, matches: 0, truncated: false })
    searches.delete(id)
    return
  }
  const include = globs(opts.include)
  const exclude = globs(opts.exclude)
  let files = 0
  let total = 0
  let batch: SearchFileResult[] = []
  let lastSend = Date.now()
  const flush = (): void => {
    if (batch.length && !sender.isDestroyed()) sender.send(EDITOR_IPC.searchResult, id, batch)
    batch = []
    lastSend = Date.now()
  }

  for await (const file of walk(root, 200_000, cancelled)) {
    const rel = relative(root, file).split(sep).join('/')
    if (include.length && !include.some((r) => r.test(rel))) continue
    if (exclude.some((r) => r.test(rel))) continue
    let buf: Buffer
    try {
      const st = await stat(file)
      if (st.size > MAX_SEARCH_FILE || st.size === 0) continue
      buf = await readFile(file)
    } catch {
      continue
    }
    const decoded = decode(buf)
    if (!decoded) continue
    files++
    const matches: SearchMatch[] = []
    const lines = decoded.text.split(/\r?\n/)
    for (let i = 0; i < lines.length && total < MAX_MATCHES; i++) {
      const line = lines[i]
      pattern.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = pattern.exec(line)) && total < MAX_MATCHES) {
        if (m[0].length === 0) {
          pattern.lastIndex++
          continue
        }
        // Keep a window of the line around the match.
        const start = Math.max(0, m.index - 16) // a little context before, so the match stays visible in a narrow panel
        const prefix = start > 0 ? '…' : ''
        const text = prefix + line.slice(start, m.index + m[0].length + 120)
        matches.push({ line: i + 1, col: m.index + 1, len: m[0].length, text, at: prefix.length + m.index - start })
        total++
      }
    }
    if (matches.length) batch.push({ path: file, matches })
    if (Date.now() - lastSend > 80) flush()
    if (total >= MAX_MATCHES || cancelled()) break
  }
  flush()
  if (!sender.isDestroyed()) sender.send(EDITOR_IPC.searchDone, id, { files, matches: total, truncated: total >= MAX_MATCHES })
  searches.delete(id)
}

// ---------- watching ----------

const watchers = new Map<number, FSWatcher>()

function watchRoot(sender: WebContents, root: string): void {
  watchers.get(sender.id)?.close()
  watchers.delete(sender.id)
  if (!root) return
  let pending = new Set<string>()
  let timer: NodeJS.Timeout | null = null
  try {
    const w = watch(root, { recursive: true }, (_event, name) => {
      if (!name) return
      const rel = name.toString()
      if (/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(rel)) return
      pending.add(join(root, rel))
      timer ??= setTimeout(() => {
        timer = null
        if (!sender.isDestroyed()) sender.send(EDITOR_IPC.changed, [...pending])
        pending = new Set()
      }, 150)
    })
    w.on('error', () => undefined)
    watchers.set(sender.id, w)
    sender.once('destroyed', () => {
      w.close()
      watchers.delete(sender.id)
    })
  } catch {
    /* network folders can't always be watched */
  }
}

// ---------- terminals ----------

interface Term {
  pty: IPty
  sender: WebContents
}
const terms = new Map<number, Term>()
let nextTerm = 1

function findOnPath(exe: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir && existsSync(join(dir, exe))) return join(dir, exe)
  }
  return null
}

function defaultShell(): string {
  const chosen = getSettings().editorShell.trim()
  if (chosen) return chosen
  if (process.platform !== 'win32') return process.env.SHELL || '/bin/bash'
  const pwsh7 = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
  return existsSync(pwsh7) ? pwsh7 : (findOnPath('pwsh.exe') ?? 'powershell.exe')
}

async function createTerminal(sender: WebContents, cwd: string, cols: number, rows: number): Promise<TerminalInfo | { error: string }> {
  const shell = defaultShell()
  try {
    const pty = await import('node-pty')
    const env = { ...process.env, TERM_PROGRAM: 'Devora', COLORTERM: 'truecolor' } as Record<string, string>
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const proc = pty.spawn(shell, /powershell|pwsh/i.test(shell) ? ['-NoLogo'] : [], {
      name: 'xterm-256color',
      cols: Math.max(10, Math.min(500, cols)),
      rows: Math.max(2, Math.min(200, rows)),
      cwd: cwd && existsSync(cwd) ? cwd : app.getPath('home'),
      env,
      useConpty: true,
      // Ends programs without node-pty's helper, which would run Facet.exe as Node (switched off in the installed app).
      useConptyDll: true
    })
    const id = nextTerm++
    terms.set(id, { pty: proc, sender })
    // Coalesce output into ~8 ms chunks: far fewer IPC messages for chatty programs.
    let buffer = ''
    let timer: NodeJS.Timeout | null = null
    proc.onData((d) => {
      buffer += d
      timer ??= setTimeout(() => {
        timer = null
        if (!sender.isDestroyed()) sender.send(EDITOR_IPC.termData, id, buffer)
        buffer = ''
      }, 8)
    })
    proc.onExit(({ exitCode }) => {
      terms.delete(id)
      if (!sender.isDestroyed()) {
        if (buffer) sender.send(EDITOR_IPC.termData, id, buffer)
        sender.send(EDITOR_IPC.termExit, id, exitCode)
      }
    })
    const name = shell.split(/[\\/]/).pop()!.replace(/\.exe$/i, '')
    return { id, title: name === 'pwsh' ? 'PowerShell 7' : name === 'powershell' ? 'PowerShell' : name, shell }
  } catch (err) {
    return { error: `The terminal couldn't start ${shell}: ${(err as Error).message}` }
  }
}

function killTerminalsOf(sender: WebContents): void {
  for (const [id, t] of terms) {
    if (t.sender === sender) {
      t.pty.kill()
      terms.delete(id)
    }
  }
}

// ---------- recents ----------

interface Recents {
  folders: string[]
  files: string[]
}
let recentsFile: JsonFile<Recents>
let recents: Recents = { folders: [], files: [] }

// ---------- IPC ----------

export function setupEditor(): void {
  recentsFile = new JsonFile<Recents>('editor-recents.json', () => recents)
  const saved = recentsFile.read() as Recents | undefined
  if (saved && Array.isArray(saved.folders) && Array.isArray(saved.files)) recents = saved

  ipcMain.handle(EDITOR_IPC.read, (_e, path: unknown) => (isPath(path) ? readText(path) : { ok: false, error: 'Invalid path' }))
  ipcMain.handle(EDITOR_IPC.write, (_e, path: unknown, text: unknown, encoding: unknown) => {
    if (!isPath(path) || typeof text !== 'string') return { ok: false, error: 'Invalid request' }
    const enc: Encoding = ['utf8', 'utf8bom', 'utf16le', 'utf16be', 'latin1'].includes(encoding as string) ? (encoding as Encoding) : 'utf8'
    return writeText(path, text, enc)
  })
  ipcMain.handle(EDITOR_IPC.saveDialog, async (e, defaultPath: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = { defaultPath: isPath(defaultPath) ? defaultPath : undefined, properties: ['showOverwriteConfirmation' as const, 'createDirectory' as const] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    return r.canceled ? null : (r.filePath ?? null)
  })
  ipcMain.handle(EDITOR_IPC.listFiles, async (_e, root: unknown) => {
    if (!isPath(root)) return []
    const out: string[] = []
    for await (const f of walk(root, MAX_LIST)) out.push(f)
    return out
  })
  ipcMain.on(EDITOR_IPC.search, (e, id: unknown, root: unknown, opts: unknown) => {
    const o = opts as SearchOptions
    if (typeof id !== 'string' || !isPath(root) || !o || typeof o.query !== 'string' || !o.query) return
    search(e.sender, id, root, { query: o.query, regex: !!o.regex, caseSensitive: !!o.caseSensitive, wholeWord: !!o.wholeWord, include: String(o.include ?? ''), exclude: String(o.exclude ?? '') })
  })
  ipcMain.on(EDITOR_IPC.searchCancel, (_e, id: unknown) => {
    if (typeof id === 'string') searches.set(id, false)
  })
  ipcMain.on(EDITOR_IPC.watch, (e, root: unknown) => watchRoot(e.sender, typeof root === 'string' ? root : ''))
  ipcMain.handle(EDITOR_IPC.recents, (_e, add: unknown) => {
    const a = add as { folder?: unknown; file?: unknown } | undefined
    const push = (list: string[], p: unknown): string[] => (isPath(p) ? [p, ...list.filter((x) => x.toLowerCase() !== p.toLowerCase())].slice(0, 20) : list)
    if (a) {
      recents = { folders: push(recents.folders, a.folder), files: push(recents.files, a.file) }
      recentsFile.save()
      // The Hub lists projects (folders) and files opened on their own.
      if (isPath(a.folder)) addRecent(a.folder)
      if (isPath(a.file)) addRecent(a.file)
    }
    return { folders: recents.folders.filter((f) => existsSync(f)), files: recents.files.filter((f) => existsSync(f)) }
  })

  ipcMain.handle(EDITOR_IPC.termCreate, (e, cwd: unknown, cols: unknown, rows: unknown) => {
    e.sender.once('destroyed', () => killTerminalsOf(e.sender))
    return createTerminal(e.sender, typeof cwd === 'string' ? cwd : '', Number(cols) || 80, Number(rows) || 24)
  })
  ipcMain.on(EDITOR_IPC.termInput, (e, id: unknown, data: unknown) => {
    const t = terms.get(Number(id))
    if (t && t.sender === e.sender && typeof data === 'string') t.pty.write(data)
  })
  ipcMain.on(EDITOR_IPC.termResize, (e, id: unknown, cols: unknown, rows: unknown) => {
    const t = terms.get(Number(id))
    const c = Number(cols)
    const r = Number(rows)
    if (t && t.sender === e.sender && c > 1 && r > 1 && c < 1000 && r < 500) t.pty.resize(Math.floor(c), Math.floor(r))
  })
  ipcMain.on(EDITOR_IPC.termKill, (e, id: unknown) => {
    const t = terms.get(Number(id))
    if (t && t.sender === e.sender) {
      t.pty.kill()
      terms.delete(Number(id))
    }
  })

  app.on('will-quit', () => {
    for (const t of terms.values()) t.pty.kill()
  })
}
