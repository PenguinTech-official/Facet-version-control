/** Types shared by Devora's Git panel and the main process. */

export interface GitFile {
  /** Path within the repository, with forward slashes. */
  path: string
  /** Full Windows path. */
  abs: string
  /** What's ready to commit: M, A, D, R, T or "" for nothing. */
  staged: string
  /** What's changed since: M, D, A (new, not in Git yet) or "". */
  changed: string
  /** Both sides changed it and Git couldn't combine them. */
  conflict: boolean
  /** Not in Git yet. */
  untracked: boolean
  /** The old name of a renamed file. */
  from?: string
}

export interface GitRepo {
  state: 'repo'
  /** Current branch; "" when a single commit is checked out instead. */
  branch: string
  commit: string
  upstream: string
  ahead: number
  behind: number
  remote: boolean
  merging: boolean
  files: GitFile[]
  /** Changed files in all, when there are too many to list. */
  total: number
}

export type GitStatus =
  | GitRepo
  /** Not a Git project, or Git isn't installed. */
  | { state: 'none' }
  | { state: 'noGit' }
  /** The project's own settings would run programs: ask first. */
  | { state: 'untrusted'; reasons: string[] }
  | { state: 'error'; error: string }

export type GitAction =
  | { do: 'init' | 'trust' | 'fetch' | 'pull' | 'merge' | 'push' | 'abortMerge' }
  | { do: 'stage' | 'unstage' | 'discard'; paths: string[] }
  /** all: nothing was chosen, so every change goes in. */
  | { do: 'commit'; message: string; all: boolean }
  | { do: 'switch' | 'create'; branch: string }

export type GitResult = { ok: true } | { ok: false; error: string; diverged?: boolean }

export interface GitBranch {
  name: string
  current: boolean
  /** Only on the server so far. */
  remote: boolean
}

export interface GitDiff {
  before: string
  after: string
  /** Why it can't be shown as text. */
  note?: string
}

export const GIT_IPC = {
  status: 'git:status',
  act: 'git:act',
  branches: 'git:branches',
  diff: 'git:diff',
  /** main -> renderer: something in the repository changed (a commit in the terminal, another program). */
  changed: 'git:changed'
} as const
