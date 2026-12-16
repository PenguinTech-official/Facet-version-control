/** Types shared by the Devora editor's UI and the main process. */

export type Eol = 'LF' | 'CRLF'
export type Encoding = 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be' | 'latin1'

export interface TextFile {
  path: string
  text: string
  encoding: Encoding
  eol: Eol
  /** Last-modified time when read, to notice changes made by other programs. */
  mtime: number
}

export type ReadResult = { ok: true; file: TextFile } | { ok: false; error: string; binary?: boolean; tooLarge?: boolean }

export interface SearchOptions {
  query: string
  regex: boolean
  caseSensitive: boolean
  wholeWord: boolean
  /** Comma-separated globs like "*.ts, src/**". Empty means every file. */
  include: string
  exclude: string
}

export interface SearchMatch {
  line: number
  /** 1-based column of the match start and its length, within `text`. */
  col: number
  len: number
  /** The line, trimmed to a window around the match. */
  text: string
  /** Where the match starts within `text`. */
  at: number
}

export interface SearchFileResult {
  path: string
  matches: SearchMatch[]
}

export interface TerminalInfo {
  id: number
  title: string
  shell: string
}

export const EDITOR_IPC = {
  read: 'editor:read',
  write: 'editor:write',
  saveDialog: 'editor:save-dialog',
  listFiles: 'editor:list-files',
  search: 'editor:search',
  searchResult: 'editor:search-result',
  searchDone: 'editor:search-done',
  searchCancel: 'editor:search-cancel',
  watch: 'editor:watch',
  changed: 'editor:changed',
  recents: 'editor:recents',
  termCreate: 'editor:term-create',
  termInput: 'editor:term-input',
  termResize: 'editor:term-resize',
  termKill: 'editor:term-kill',
  termData: 'editor:term-data',
  termExit: 'editor:term-exit'
} as const

/** Folders never worth searching or listing. */
export const IGNORED_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'out', 'dist', 'build', '.next', '.nuxt', '.cache', '__pycache__', '.venv', 'venv', 'target', 'bin', 'obj', '.idea', '.vs', 'coverage'])

/** Monaco language id for a file name. Monaco knows the rest by extension once registered; these are the common ones. */
export function languageFor(name: string): string {
  const lower = name.toLowerCase()
  const special: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'makefile', '.gitignore': 'ignore', '.env': 'ini', 'cmakelists.txt': 'cmake' }
  if (special[lower]) return special[lower]
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
  const map: Record<string, string> = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
    json: 'json', jsonc: 'json', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less',
    py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', c: 'c', h: 'cpp', cpp: 'cpp', cc: 'cpp', hpp: 'cpp',
    cs: 'csharp', php: 'php', sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell', psm1: 'powershell', bat: 'bat', cmd: 'bat', sql: 'sql',
    lua: 'lua', swift: 'swift', dart: 'dart', xml: 'xml', svg: 'xml', xaml: 'xml', csproj: 'xml', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini',
    cfg: 'ini', conf: 'ini', r: 'r', pl: 'perl', scala: 'scala', graphql: 'graphql', gql: 'graphql', vue: 'html', svelte: 'html', tex: 'latex',
    sol: 'sol', fs: 'fsharp', ex: 'elixir', exs: 'elixir', clj: 'clojure', coffee: 'coffeescript', pug: 'pug', hbs: 'handlebars', proto: 'protobuf',
    tf: 'hcl', hcl: 'hcl', m: 'objective-c', vb: 'vb', jl: 'julia', pas: 'pascal'
  }
  return map[ext] ?? 'plaintext'
}
