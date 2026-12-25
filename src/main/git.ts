import { app, ipcMain, shell, type WebContents } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { GIT_IPC, type GitAction, type GitBranch, type GitDiff, type GitFile, type GitResult, type GitStatus } from '@shared/git'
import { decode } from './editor'

/**
 * Devora's Git: runs the Git installed on this PC, so sign-ins (Git Credential Manager, SSH keys), hooks and settings
 * are the same as in a terminal. Devora never sees a password.
 *
 * A project's own .git folder can name programs that Git runs (hooks, filters, a file monitor). A folder from a
 * stranger could use that, so such a project is only read once you've said you trust it.
 */

const MAX_FILES = 3000
const MAX_DIFF = 5 * 1024 * 1024

interface Repo {
  root: string
  /** The repository's top folder, spelled the way the project folder is. */
  top: string
  gitDir: string
}

function findGit(): string | null {
  // Only full folders from PATH: never a git.exe lying in the project itself.
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(dir, 'git.exe')
    if (dir && isAbsolute(dir) && existsSync(p)) return p
  }
  for (const base of [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]) {
    const p = base && join(base, 'Git', 'cmd', 'git.exe')
    if (p && existsSync(p)) return p
  }
  return null
}

interface Out {
  code: number
  out: Buffer
  err: string
}

function git(cwd: string, args: string[], opts: { input?: string; ms?: number; max?: number } = {}): Promise<Out> {
  return new Promise((ok) => {
    const exe = findGit()
    if (!exe) return ok({ code: -1, out: Buffer.alloc(0), err: 'Git is not installed' })
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C.UTF-8' } as NodeJS.ProcessEnv
    delete env.GIT_DIR
    delete env.GIT_WORK_TREE
    delete env.GIT_INDEX_FILE
    const p = spawn(exe, ['--literal-pathspecs', '-c', 'core.quotepath=false', '-c', 'safe.bareRepository=explicit', ...args], { cwd, env, windowsHide: true, stdio: 'pipe' })
    const out: Buffer[] = []
    let size = 0
    let err = ''
    const max = opts.max ?? 32 * 1024 * 1024
    const timer = setTimeout(() => ((err += '\nIt took too long, so it was stopped.'), p.kill()), opts.ms ?? 60_000)
    p.stdout.on('data', (d: Buffer) => {
      size += d.length
      if (size > max) p.kill()
      else out.push(d)
    })
    p.stderr.on('data', (d: Buffer) => err.length < 20_000 && (err += d.toString('utf8')))
    p.stdin.on('error', () => undefined)
    p.on('error', (e) => (clearTimeout(timer), ok({ code: -1, out: Buffer.alloc(0), err: e.message })))
    p.on('close', (code) => (clearTimeout(timer), ok({ code: size > max ? -2 : (code ?? -1), out: Buffer.concat(out), err: err.trim() })))
    p.stdin.end(opts.input ?? '')
  })
}

async function findRepo(root: string): Promise<Repo | null | { error: string }> {
  const r = await git(root, ['rev-parse', '--show-prefix', '--absolute-git-dir'])
  if (r.code !== 0) return /not a git repository/i.test(r.err) || r.code === -1 ? null : { error: friendly(r.err) }
  const [prefix = '', gitDir = ''] = r.out.toString('utf8').split(/\r?\n/)
  const up = prefix.split('/').filter(Boolean).map(() => '..')
  return { root, top: resolve(root, ...up), gitDir: resolve(gitDir) }
}

// ---------- trust ----------

const trustFile = (): string => join(app.getPath('userData'), 'git-trusted.json')
function trusted(): string[] {
  try {
    const v = JSON.parse(readFileSync(trustFile(), 'utf8')) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Settings and hooks in the project itself that make Git run programs. */
async function programsIn(repo: Repo): Promise<string[]> {
  const found = new Set<string>()
  const r = await git(repo.top, ['config', '--list', '--show-scope', '--name-only', '-z'])
  if (r.code !== 0) return ['settings that could not be read']
  const parts = r.out.toString('utf8').split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== 'local' && parts[i] !== 'worktree') continue
    const key = parts[i + 1].toLowerCase()
    if (/^(core\.(fsmonitor|sshcommand|hookspath|editor|askpass|gitproxy|pager|alternaterefscommand)|filter\..*\.(clean|smudge|process)|diff\.external|diff\..*\.(command|textconv)|merge\..*\.driver|credential\.(.*\.)?helper|gpg\.(.*\.)?program|remote\..*\.(uploadpack|receivepack|vcs)|sequence\.editor|hook\..*)$/.test(key)) found.add(key)
  }
  try {
    for (const f of readdirSync(join(repo.gitDir, 'hooks'))) if (!f.endsWith('.sample')) found.add(`hook: ${f}`)
  } catch {
    /* no hooks folder */
  }
  return [...found]
}

const isTrusted = (repo: Repo): boolean => trusted().includes(repo.gitDir.toLowerCase())

// ---------- status ----------

function parse(out: string, top: string): { files: GitFile[]; head: Record<string, string>; total: number } {
  const head: Record<string, string> = {}
  const files: GitFile[] = []
  let total = 0
  const add = (f: Omit<GitFile, 'abs'>): void => {
    total++
    if (files.length < MAX_FILES) files.push({ ...f, abs: join(top, f.path) })
  }
  const letter = (c: string): string => (c === '.' ? '' : c === 'C' ? 'A' : c)
  const items = out.split('\0')
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const kind = it[0]
    if (kind === '#') {
      const [, k, ...v] = it.split(' ')
      head[k] = v.join(' ')
    } else if (kind === '?') add({ path: it.slice(2), staged: '', changed: 'A', conflict: false, untracked: true })
    else if (kind === '1' || kind === '2' || kind === 'u') {
      const skip = kind === '1' ? 8 : kind === '2' ? 9 : 10
      const f = it.split(' ')
      const path = f.slice(skip).join(' ')
      const xy = f[1]
      const conflict = kind === 'u'
      add({ path, staged: conflict ? '' : letter(xy[0]), changed: conflict ? 'M' : letter(xy[1]), conflict, untracked: false, from: kind === '2' ? items[++i] : undefined })
    }
  }
  return { files, head, total }
}

async function status(sender: WebContents, root: string): Promise<GitStatus> {
  if (!findGit()) return { state: 'noGit' }
  const repo = await findRepo(root)
  if (!repo) return { state: 'none' }
  if ('error' in repo) return { state: 'error', error: repo.error }
  if (!isTrusted(repo)) {
    const reasons = await programsIn(repo)
    if (reasons.length) return { state: 'untrusted', reasons }
  }
  watchRepo(sender, repo)
  const [r, remotes] = await Promise.all([
    git(repo.top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=dirty']),
    git(repo.top, ['remote'])
  ])
  if (r.code !== 0) return { state: 'error', error: r.code === -2 ? 'There are too many changed files to show.' : friendly(r.err) }
  const { files, head, total } = parse(r.out.toString('utf8'), repo.top)
  const ab = /\+(\d+) -(\d+)/.exec(head['branch.ab'] ?? '')
  const oid = head['branch.oid'] ?? ''
  return {
    state: 'repo',
    branch: head['branch.head'] === '(detached)' ? '' : (head['branch.head'] ?? ''),
    commit: oid === '(initial)' ? '' : oid,
    upstream: head['branch.upstream'] ?? '',
    ahead: Number(ab?.[1] ?? 0),
    behind: Number(ab?.[2] ?? 0),
    remote: remotes.out.length > 0,
    merging: existsSync(join(repo.gitDir, 'MERGE_HEAD')),
    files,
    total
  }
}

// ---------- watching .git (commits, switches and fetches made elsewhere) ----------

const watchers = new Map<number, { dir: string; w: FSWatcher }>()

function watchRepo(sender: WebContents, repo: Repo): void {
  const old = watchers.get(sender.id)
  if (old?.dir === repo.gitDir) return
  old?.w.close()
  try {
    let timer: NodeJS.Timeout | null = null
    const w = watch(repo.gitDir, (_e, name) => {
      if (!name || !/^(HEAD|index|MERGE_HEAD|FETCH_HEAD|ORIG_HEAD|packed-refs|config)$/.test(name.toString())) return
      timer ??= setTimeout(() => {
        timer = null
        if (!sender.isDestroyed()) sender.send(GIT_IPC.changed)
      }, 200)
    })
    w.on('error', () => undefined)
    if (!old) {
      const id = sender.id
      sender.once('destroyed', () => {
        watchers.get(id)?.w.close()
        watchers.delete(id)
      })
    }
    watchers.set(sender.id, { dir: repo.gitDir, w })
  } catch {
    /* network folders can't always be watched */
  }
}

// ---------- actions ----------

/** Git's message in plain words where a common cause is known; otherwise its own last lines. */
function friendly(err: string): string {
  if (/please tell me who you are|unable to auto-detect email/i.test(err)) return 'Git needs your name and e-mail first. In the terminal, run: git config --global user.name "Your name" and git config --global user.email "you@example.com"'
  if (/authentication failed|could not read username|permission denied \(publickey|terminal prompts disabled|403/i.test(err)) return "The server didn't accept your sign-in. Run git push once in the terminal to sign in, then try again here."
  if (/could not resolve host|failed to connect|connection timed out|network is unreachable/i.test(err)) return "The server can't be reached. Check your internet connection."
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(err)) return 'The server has newer commits. Pull first, then push again.'
  if (/would be overwritten by (merge|checkout)/i.test(err)) return 'Some of your changed files would be overwritten. Commit or discard those changes first.'
  if (/dubious ownership/i.test(err)) return 'This project belongs to another Windows user, so Git refuses to open it.'
  if (/index\.lock/i.test(err)) return 'Another Git program is working on this project. Try again in a moment.'
  if (/couldn't find remote ref/i.test(err)) return "The branch doesn't exist on the server any more."
  const lines = err.split(/\r?\n/).filter((l) => l.trim() && !/^hint:/i.test(l))
  return (lines.slice(-4).join('\n') || 'Git stopped without saying why.').replace(/^(fatal|error): /gm, '').slice(0, 600)
}

const validBranch = (b: unknown): b is string => typeof b === 'string' && b.length > 0 && b.length < 200 && !b.startsWith('-') && !/[\s~^:?*[\\\x00-\x1f]|\.\.|@\{/.test(b)
const NET = 5 * 60_000

async function act(root: string, a: GitAction): Promise<GitResult> {
  if (a.do === 'init') return done(await git(root, ['init']))
  const repo = await findRepo(root)
  if (!repo || 'error' in repo) return { ok: false, error: repo ? repo.error : 'This folder is no longer a Git project.' }
  if (a.do === 'trust') {
    writeFileSync(trustFile(), JSON.stringify([...new Set([...trusted(), repo.gitDir.toLowerCase()])], null, 1))
    return { ok: true }
  }
  if (!isTrusted(repo) && (await programsIn(repo)).length) return { ok: false, error: "This project isn't trusted yet." }
  const run = (args: string[], opts = {}): Promise<Out> => git(repo.top, args, opts)
  const fromList = ['--pathspec-from-file=-', '--pathspec-file-nul']

  if (a.do === 'stage' || a.do === 'unstage' || a.do === 'discard') {
    // Only files Git itself reports as changed, so nothing else can be touched.
    const s = await run(['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=dirty'])
    if (s.code !== 0) return done(s)
    const want = new Set(a.paths)
    const files = parse(s.out.toString('utf8'), repo.top).files.filter((f) => want.has(f.path))
    if (!files.length) return { ok: true }
    if (a.do === 'stage') return done(await run(['add', '-A', ...fromList], { input: files.map((f) => f.path).join('\0') }))
    if (a.do === 'unstage') return done(await run(['reset', '-q', ...fromList], { input: files.flatMap((f) => (f.from ? [f.path, f.from] : [f.path])).join('\0') }))
    // New files go to the Recycle Bin; changed ones return to what's staged or committed.
    for (const f of files.filter((x) => x.untracked)) {
      try {
        await shell.trashItem(f.abs)
      } catch {
        return { ok: false, error: `${f.path} couldn't be moved to the Recycle Bin.` }
      }
    }
    const tracked = files.filter((f) => !f.untracked && !f.conflict && f.changed)
    return tracked.length ? done(await run(['restore', '--worktree', ...fromList], { input: tracked.map((f) => f.path).join('\0') })) : { ok: true }
  }

  switch (a.do) {
    case 'commit': {
      if (!a.message.trim()) return { ok: false, error: 'Write a short message first.' }
      if (a.all) {
        const r = await run(['add', '-A'])
        if (r.code !== 0) return done(r)
      }
      return done(await run(['commit', '-F', '-'], { input: a.message, ms: NET }))
    }
    case 'fetch':
      return done(await run(['fetch', '--prune'], { ms: NET }))
    case 'pull': {
      const r = await run(['pull', '--ff-only'], { ms: NET })
      return r.code !== 0 && /not possible to fast-forward|diverg/i.test(r.err) ? { ok: false, diverged: true, error: 'You and the server both have new commits.' } : done(r)
    }
    case 'merge': {
      const r = await run(['pull', '--no-rebase', '--no-edit'], { ms: NET })
      return r.code !== 0 && /conflict/i.test(r.out.toString('utf8') + r.err)
        ? { ok: false, error: 'Some files were changed on both sides. Fix the ones under Conflicts, mark them as solved, then commit.' }
        : done(r)
    }
    case 'push': {
      const up = await run(['rev-parse', '--abbrev-ref', '@{upstream}'])
      if (up.code === 0) return done(await run(['push'], { ms: NET }))
      const remotes = (await run(['remote'])).out.toString('utf8').split(/\r?\n/).filter(Boolean)
      if (!remotes.length) return { ok: false, error: "This project isn't connected to a server such as GitHub yet." }
      return done(await run(['push', '-u', remotes.includes('origin') ? 'origin' : remotes[0], 'HEAD'], { ms: NET }))
    }
    case 'abortMerge':
      return done(await run(['merge', '--abort']))
    case 'switch':
      return validBranch(a.branch) ? done(await run(['switch', a.branch])) : { ok: false, error: "That isn't a branch name." }
    case 'create':
      return validBranch(a.branch) ? done(await run(['switch', '-c', a.branch])) : { ok: false, error: 'A branch name can’t have spaces or any of ~ ^ : ? * [ \\' }
  }
}

const done = (r: Out): GitResult => (r.code === 0 ? { ok: true } : { ok: false, error: friendly(r.err || r.out.toString('utf8')) })

async function branches(root: string): Promise<GitBranch[]> {
  const r = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(HEAD)', 'refs/heads', 'refs/remotes'])
  if (r.code !== 0) return []
  const list: GitBranch[] = []
  const names = new Set<string>()
  const rows = r.out.toString('utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split('\0'))
  for (const [ref, head] of rows) {
    if (!ref.startsWith('refs/heads/')) continue
    names.add(ref.slice(11))
    list.push({ name: ref.slice(11), current: head === '*', remote: false })
  }
  for (const [ref] of rows) {
    const m = /^refs\/remotes\/[^/]+\/(.+)$/.exec(ref)
    if (!m || m[1] === 'HEAD' || names.has(m[1])) continue
    names.add(m[1])
    list.push({ name: m[1], current: false, remote: true })
  }
  return list.slice(0, 500)
}

/** Both versions of a file. staged: last commit against what's ready to commit; else that against the file on disk. */
async function diff(root: string, path: string, staged: boolean, from?: string): Promise<GitDiff> {
  const repo = await findRepo(root)
  const none = { before: '', after: '' }
  if (!repo || 'error' in repo) return { ...none, note: 'This folder is no longer a Git project.' }
  const abs = resolve(repo.top, path)
  if (!abs.toLowerCase().startsWith(repo.top.toLowerCase().replace(/\\?$/, '\\'))) return { ...none, note: 'Not in this project.' }
  // cat-file gives the stored bytes and never runs the project's converters. Missing: a new or deleted file.
  const blob = async (spec: string): Promise<Buffer | null> => {
    const r = await git(repo.top, ['cat-file', 'blob', spec], { max: MAX_DIFF })
    if (r.code === -2) throw new Error('large')
    return r.code === 0 ? r.out : null
  }
  const disk = async (): Promise<Buffer | null> => {
    try {
      const st = statSync(abs)
      if (!st.isFile()) return null
      if (st.size > MAX_DIFF) throw new Error('large')
      return await readFile(abs)
    } catch (e) {
      if ((e as Error).message === 'large') throw e
      return null
    }
  }
  try {
    const [a, b] = staged ? [await blob(`HEAD:${from ?? path}`), await blob(`:0:${path}`)] : [(await blob(`:0:${path}`)) ?? (await blob(`HEAD:${path}`)), await disk()]
    const before = a ? decode(a) : { text: '' }
    const after = b ? decode(b) : { text: '' }
    if (!before || !after) return { ...none, note: "This isn't a text file, so the change can't be shown." }
    return { before: before.text, after: after.text }
  } catch {
    return { ...none, note: 'This file is too large to compare here.' }
  }
}

export function setupGit(): void {
  const isRoot = (p: unknown): p is string => typeof p === 'string' && isAbsolute(p) && existsSync(p) && dirname(p) !== ''
  ipcMain.handle(GIT_IPC.status, (e, root: unknown) => (isRoot(root) ? status(e.sender, root) : { state: 'none' }))
  // One at a time: two Git commands at once would trip over each other's lock.
  let queue: Promise<unknown> = Promise.resolve()
  ipcMain.handle(GIT_IPC.act, (_e, root: unknown, action: unknown) => {
    const a = action as GitAction
    if (!isRoot(root) || !a || typeof a.do !== 'string') return { ok: false, error: 'Invalid request' }
    if ('paths' in a && !(Array.isArray(a.paths) && a.paths.every((p) => typeof p === 'string'))) return { ok: false, error: 'Invalid request' }
    if (a.do === 'commit' && typeof a.message !== 'string') return { ok: false, error: 'Invalid request' }
    const next = queue.then(() => act(root, a)).catch((err: Error) => ({ ok: false, error: err.message }))
    queue = next
    return next
  })
  ipcMain.handle(GIT_IPC.branches, (_e, root: unknown) => (isRoot(root) ? branches(root) : []))
  ipcMain.handle(GIT_IPC.diff, (_e, root: unknown, path: unknown, staged: unknown, from: unknown) =>
    isRoot(root) && typeof path === 'string' ? diff(root, path, staged === true, typeof from === 'string' ? from : undefined) : { before: '', after: '', note: 'Invalid request' }
  )
}
