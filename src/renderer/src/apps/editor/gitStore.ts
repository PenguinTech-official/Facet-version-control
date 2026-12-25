import { create } from 'zustand'
import type { GitAction, GitFile, GitResult, GitStatus } from '@shared/git'
import { ask } from './dialog'
import { anyDirty, saveAll } from './documents'
import { useEditor } from './editorStore'

interface GitState {
  status: GitStatus | null
  /** What Git is doing now, for the panel ("Pulling…"). */
  busy: string
  error: string
  message: string
  /** Bumped after each refresh, so an open comparison reads its file again. */
  version: number
  /** Letter for each changed file (lower-case path), and the folders that contain them. */
  marks: Map<string, string>
  folders: Set<string>
}

export const useGit = create<GitState>(() => ({ status: null, busy: '', error: '', message: '', version: 0, marks: new Map(), folders: new Set() }))

export const letterOf = (f: GitFile): string => (f.conflict ? '!' : f.untracked ? 'U' : f.changed || f.staged)

function marksOf(files: GitFile[]): Pick<GitState, 'marks' | 'folders'> {
  const marks = new Map<string, string>()
  const folders = new Set<string>()
  for (const f of files) {
    const p = f.abs.toLowerCase()
    marks.set(p, letterOf(f))
    for (let i = p.lastIndexOf('\\'); i > 2; i = p.lastIndexOf('\\', i - 1)) {
      const dir = p.slice(0, i)
      if (folders.has(dir)) break
      folders.add(dir)
    }
  }
  return { marks, folders }
}

let running = false
let again = false
let waiting: Promise<void> = Promise.resolve()

/** Reads the project's state; calls while one is running lead to a single extra run. */
export function refreshGit(): Promise<void> {
  if (running) again = true
  else waiting = readStatus()
  return waiting
}

async function readStatus(): Promise<void> {
  running = true
  try {
    do {
      again = false
      const root = useEditor.getState().root
      const status = root ? await window.facet.git.status(root) : null
      if (root !== useEditor.getState().root) again = true
      else useGit.setState((s) => ({ status, version: s.version + 1, ...marksOf(status?.state === 'repo' ? status.files : []) }))
    } while (again)
  } finally {
    running = false
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
export function refreshGitSoon(): void {
  clearTimeout(timer)
  timer = setTimeout(() => void refreshGit(), 250)
}

const BUSY: Partial<Record<GitAction['do'], string>> = { fetch: 'Checking the server…', pull: 'Pulling…', merge: 'Combining…', push: 'Pushing…', commit: 'Committing…', switch: 'Switching…', create: 'Creating…' }

/** Runs one Git action, then refreshes. Only one at a time. */
export async function gitDo(a: GitAction): Promise<GitResult> {
  if (useGit.getState().busy) return { ok: false, error: '' }
  return perform(a)
}

async function perform(a: GitAction): Promise<GitResult> {
  const root = useEditor.getState().root
  if (!root) return { ok: false, error: '' }
  useGit.setState({ busy: BUSY[a.do] ?? 'Working…', error: '' })
  let r: GitResult
  try {
    r = await window.facet.git.act(root, a)
  } catch (e) {
    r = { ok: false, error: (e as Error).message }
  }
  useGit.setState({ error: r.ok || r.diverged ? '' : r.error })
  // Busy until the panel shows the result, so nothing is clicked on an old state.
  await refreshGit().finally(() => useGit.setState({ busy: '' }))
  return r
}

/** Files open here with unsaved changes would be left out of a commit or clash with a switch. False: cancelled. */
async function saveFirst(what: string): Promise<boolean> {
  if (!anyDirty()) return true
  const c = await ask('Save your open files first?', [{ label: 'Save all', kind: 'primary' }, { label: 'Continue without saving' }, { label: 'Cancel' }], `Some files have unsaved changes. ${what}`)
  if (c === 2) return false
  if (c === 0) {
    await saveAll()
    if (anyDirty()) return false
  }
  return true
}

export async function commit(): Promise<void> {
  const { message, status, busy } = useGit.getState()
  if (status?.state !== 'repo' || busy) return
  if (!message.trim()) return useGit.setState({ error: 'Write a short message first: what did you change?' })
  if (!(await saveFirst("Unsaved changes won't be in the commit."))) return
  // Busy from here, so a second click can't start another commit while the latest state is read.
  if (useGit.getState().busy) return
  useGit.setState({ busy: 'Committing…', error: '' })
  await refreshGit().catch(() => undefined)
  const now = useGit.getState().status
  if (now?.state !== 'repo') return useGit.setState({ busy: '' })
  if (now.files.some((f) => f.conflict)) return useGit.setState({ busy: '', error: 'Solve the files under Conflicts first.' })
  // Nothing chosen: the button says it commits everything.
  const all = !now.files.some((f) => f.staged) && !now.merging
  if ((await perform({ do: 'commit', message, all })).ok) useGit.setState({ message: '' })
}

export async function pull(): Promise<void> {
  if (!(await saveFirst('New versions from the server could clash with them.'))) return
  const r = await gitDo({ do: 'pull' })
  if (r.ok || !r.diverged) return
  const c = await ask('You and the server both have new commits', [{ label: 'Combine them', kind: 'primary' }, { label: 'Cancel' }], 'Git will combine both sides. If the same lines changed on both, it asks you to choose.')
  if (c === 0) await gitDo({ do: 'merge' })
}

export async function switchTo(branch: string, create = false): Promise<boolean> {
  if (!(await saveFirst('Switching branches replaces the files on disk.'))) return false
  return (await gitDo({ do: create ? 'create' : 'switch', branch })).ok
}

export async function discard(files: GitFile[]): Promise<void> {
  const fresh = files.filter((f) => f.untracked).length
  const old = files.length - fresh
  const what = files.length === 1 ? `“${files[0].path.split('/').pop()}”` : `${files.length} files`
  const c = await ask(
    fresh === files.length ? `Move ${what} to the Recycle Bin?` : `Discard your changes to ${what}?`,
    [{ label: fresh === files.length ? 'Move to Recycle Bin' : 'Discard changes', kind: 'danger' }, { label: 'Cancel' }],
    [old > 0 && "Your changes since the last commit are lost. This can't be undone.", fresh > 0 && 'New files go to the Recycle Bin.'].filter(Boolean).join(' ')
  )
  if (c === 0) await gitDo({ do: 'discard', paths: files.map((f) => f.path) })
}

/** Opens the comparison of a changed file in a tab. */
export function openDiff(f: GitFile, staged: boolean): void {
  const s = useEditor.getState()
  const id = `d:${staged ? 'staged' : 'work'}:${f.path}`
  if (s.tabs.some((t) => t.id === id)) return s.activate(id)
  s.addTab({ id, path: null, name: `${f.path.split('/').pop()} (${staged ? 'ready to commit' : 'changes'})`, language: 'plaintext', encoding: 'utf8', eol: 'LF', dirty: false, mtime: 0, diff: { path: f.path, abs: f.abs, staged, from: f.from } })
}
