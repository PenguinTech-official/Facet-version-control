import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, FileText, GitBranch as BranchIcon, LoaderCircle, Minus, Plus, RefreshCw, ShieldAlert, Undo2 } from 'lucide-react'
import type { GitBranch, GitFile } from '@shared/git'
import { baseName, openFile } from './documents'
import { useEditor } from './editorStore'
import { commit, discard, gitDo, letterOf, openDiff, pull, refreshGit, switchTo, useGit } from './gitStore'

const WORD: Record<string, string> = { M: 'Changed', A: 'New', U: 'New, not in Git yet', D: 'Deleted', R: 'Renamed', T: 'Type changed', '!': 'Changed on both sides' }

/** Devora's Git side panel: message and commit, what's ready, what's changed; the branch, pull and push on top. */
export function GitPanel() {
  const { status, busy, error, message } = useGit()
  const [branchOpen, setBranchOpen] = useState(false)
  useEffect(() => void refreshGit(), [])

  if (!status) return <div className="side-empty">Reading the project…</div>
  if (status.state === 'noGit')
    return (
      <div className="side-empty">
        <p>Git isn't installed on this PC.</p>
        <p className="setting-hint">Install it from git-scm.com, then restart Devora.</p>
      </div>
    )
  if (status.state === 'none')
    return (
      <div className="side-empty">
        <p>This folder isn't a Git project yet.</p>
        <button className="btn primary" onClick={() => void gitDo({ do: 'init' })}>
          Start using Git here
        </button>
        {error && <p className="setting-hint error">{error}</p>}
      </div>
    )
  if (status.state === 'untrusted')
    return (
      <div className="side-empty">
        <p>
          <ShieldAlert size={16} /> Do you trust this project?
        </p>
        <p className="setting-hint">It has its own Git settings that run programs on your PC. Only continue if you know where the project comes from.</p>
        <ul className="git-reasons">
          {status.reasons.slice(0, 8).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <button className="btn" onClick={() => void gitDo({ do: 'trust' })}>
          Trust and use Git
        </button>
      </div>
    )
  if (status.state === 'error')
    return (
      <div className="side-empty">
        <p>{status.error}</p>
        <button className="btn" onClick={() => void refreshGit()}>
          Try again
        </button>
      </div>
    )

  const { files } = status
  const conflicts = files.filter((f) => f.conflict)
  const ready = files.filter((f) => f.staged)
  const changes = files.filter((f) => f.changed && !f.conflict)
  const count = ready.length || changes.length
  const paths = (list: GitFile[]): string[] => list.map((f) => f.path)
  const label = status.merging && !ready.length ? 'Finish combining' : !count ? 'Nothing to commit' : `Commit ${ready.length ? '' : 'all '}${count} file${count === 1 ? '' : 's'}`

  return (
    <div className="git">
      <div className="git-bar">
        <button className="git-branch" onClick={() => setBranchOpen(!branchOpen)} aria-expanded={branchOpen} title="Switch or create a branch">
          <BranchIcon size={14} />
          <span>{status.branch || `commit ${status.commit.slice(0, 7)}`}</span>
          <ChevronDown size={13} />
        </button>
        {status.remote && (
          <>
            <button className="icon-btn small" disabled={!!busy} title="Check the server for new commits" aria-label="Fetch" onClick={() => void gitDo({ do: 'fetch' })}>
              <RefreshCw size={14} className={busy ? 'spin' : undefined} />
            </button>
            {status.upstream && (
              <button className="git-sync" disabled={!!busy} title="Pull: get new commits from the server" aria-label={`Pull, ${status.behind} waiting`} onClick={() => void pull()}>
                <ArrowDown size={14} /> {status.behind || ''}
              </button>
            )}
            <button
              className="git-sync"
              disabled={!!busy || !status.commit || !status.branch}
              title={status.upstream ? 'Push: send your commits to the server' : 'Publish this branch to the server'}
              aria-label={`Push, ${status.ahead} waiting`}
              onClick={() => void gitDo({ do: 'push' })}
            >
              <ArrowUp size={14} /> {status.upstream ? status.ahead || '' : 'Publish'}
            </button>
          </>
        )}
      </div>
      {branchOpen && <Branches onDone={() => setBranchOpen(false)} />}

      <textarea
        className="git-message"
        rows={3}
        value={message}
        placeholder="What did you change? (Ctrl+Enter commits)"
        aria-label="Commit message"
        onChange={(e) => useGit.setState({ message: e.target.value, error: '' })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault()
            if (count || status.merging) void commit()
          }
        }}
      />
      <button className="btn primary git-commit" disabled={!!busy || (!count && !status.merging)} onClick={() => void commit()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />} {busy || label}
      </button>
      {error && (
        <p className="setting-hint error git-error" role="alert">
          {error}
        </p>
      )}
      {status.merging && (
        <button className="btn git-commit" disabled={!!busy} onClick={() => void gitDo({ do: 'abortMerge' })}>
          Cancel combining
        </button>
      )}

      <div className="git-lists">
        <Group title="Conflicts" files={conflicts} staged={false} />
        <Group title="Ready to commit" files={ready} staged onAll={() => void gitDo({ do: 'unstage', paths: paths(ready) })} />
        <Group title="Changes" files={changes} staged={false} onAll={() => void gitDo({ do: 'stage', paths: paths(changes) })} />
        {!files.length && <p className="side-empty">Everything is committed.</p>}
        {status.total > files.length && <p className="side-empty">Showing the first {files.length} of {status.total} files.</p>}
      </div>
    </div>
  )
}

function Group({ title, files, staged, onAll }: { title: string; files: GitFile[]; staged: boolean; onAll?(): void }) {
  const [open, setOpen] = useState(true)
  const [all, setAll] = useState(false)
  const active = useEditor((s) => s.activeId)
  if (!files.length) return null
  const shown = all ? files : files.slice(0, 200)
  return (
    <section>
      <div className="git-group">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronDown size={13} className={open ? undefined : 'closed'} /> {title} <span className="dim">{files.length}</span>
        </button>
        {onAll && (
          <button className="icon-btn small" title={staged ? 'Take all out of the commit' : 'Add all to the commit'} aria-label={staged ? 'Unstage all' : 'Stage all'} onClick={onAll}>
            {staged ? <Minus size={14} /> : <Plus size={14} />}
          </button>
        )}
      </div>
      {open &&
        shown.map((f) => {
          const letter = staged ? f.staged : letterOf(f)
          const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : ''
          const id = `d:${staged ? 'staged' : 'work'}:${f.path}`
          const show = (): void => (f.conflict ? void openFile(f.abs) : openDiff(f, staged))
          return (
            <div key={f.path} className={`git-row${active === id ? ' on' : ''}`} title={`${f.path}\n${WORD[letter] ?? ''}${f.from ? ` from ${f.from}` : ''}`}>
              <button className="git-file" onClick={show}>
                <span className={`git-name m-${letter}`}>{baseName(f.path)}</span>
                <span className="git-dir">{folder}</span>
              </button>
              <span className="git-tools">
                {(staged ? f.staged : f.changed) !== 'D' && (
                  <button className="icon-btn small" title="Open file" aria-label={`Open ${f.path}`} onClick={() => void openFile(f.abs)}>
                    <FileText size={13} />
                  </button>
                )}
                {!staged && !f.conflict && (
                  <button className="icon-btn small" title={f.untracked ? 'Move to the Recycle Bin' : 'Discard changes'} aria-label={`Discard ${f.path}`} onClick={() => void discard([f])}>
                    <Undo2 size={13} />
                  </button>
                )}
                <button
                  className="icon-btn small"
                  title={staged ? 'Take out of the commit' : f.conflict ? 'Mark as solved' : 'Add to the commit'}
                  aria-label={`${staged ? 'Unstage' : 'Stage'} ${f.path}`}
                  onClick={() => void gitDo({ do: staged ? 'unstage' : 'stage', paths: [f.path] })}
                >
                  {staged ? <Minus size={14} /> : f.conflict ? <Check size={14} /> : <Plus size={14} />}
                </button>
              </span>
              <span className={`git-letter m-${letter}`}>{letter}</span>
            </div>
          )
        })}
      {open && !all && files.length > shown.length && (
        <button className="link-btn git-more" onClick={() => setAll(true)}>
          Show all {files.length}
        </button>
      )}
    </section>
  )
}

function Branches({ onDone }: { onDone(): void }) {
  const root = useEditor((s) => s.root)!
  const version = useGit((s) => s.version)
  const busy = useGit((s) => s.busy)
  const [list, setList] = useState<GitBranch[]>([])
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    let live = true
    void window.facet.git.branches(root).then((b) => live && setList(b))
    return () => {
      live = false
    }
  }, [root, version])
  const name = text.trim()
  const shown = list.filter((b) => b.name.toLowerCase().includes(name.toLowerCase()))
  const go = async (b: string, create = false): Promise<void> => {
    if (await switchTo(b, create)) onDone()
  }
  return (
    <div className="git-branches" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onDone())}>
      <input ref={input} className="git-find" value={text} placeholder="Find or name a new branch" aria-label="Find or name a new branch" spellCheck={false} onChange={(e) => setText(e.target.value)} />
      <div className="git-branch-list">
        {shown.map((b) => (
          <button key={b.name} disabled={!!busy || b.current} onClick={() => void go(b.name)}>
            <BranchIcon size={13} /> <span>{b.name}</span>
            {b.current ? <Check size={13} /> : b.remote ? <span className="dim">on the server</span> : null}
          </button>
        ))}
        {name && !list.some((b) => b.name === name) && (
          <button disabled={!!busy} onClick={() => void go(name, true)}>
            <Plus size={13} /> <span>Create “{name}”</span>
          </button>
        )}
      </div>
    </div>
  )
}
