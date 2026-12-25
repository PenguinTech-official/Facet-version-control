import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Columns2,
  Eye,
  FilePlus,
  Files,
  FolderOpen,
  GitBranch,
  Keyboard,
  PanelLeft,
  Save,
  SaveAll,
  Search,
  Settings as SettingsIcon,
  SquareTerminal,
  Type,
  WrapText,
  X,
  XCircle
} from 'lucide-react'
import { APPS } from '@shared/types'
import type { Encoding } from '@shared/editor'
import { TitleBar } from '../../components/TitleBar'
import { AppIcon } from '../../components/AppIcon'
import { Select } from '../../components/Select'
import { useAppKeys } from '../../hooks/useShortcuts'
import { useStore } from '../../store'
import { AskDialog, ask } from './dialog'
import {
  anyDirty,
  baseName,
  closeAll,
  closeTab,
  getDoc,
  newFile,
  onDiskChanges,
  openFile,
  resolveConflict,
  save,
  saveAll,
  saveView,
  setEditor,
  setEncoding,
  setEol,
  setLanguage,
  setNotifier
} from './documents'
import { useEditor, type EditorTab } from './editorStore'
import { DiffView } from './DiffView'
import { FileTree, refreshTree, resetTree } from './FileTree'
import { GitPanel } from './GitPanel'
import { pull, refreshGit, refreshGitSoon, useGit } from './gitStore'
import { MarkdownPreview } from './MarkdownPreview'
import { applyTheme, monaco } from './monaco'
import { QuickOpen, invalidateFileList } from './QuickOpen'
import { SearchPanel } from './SearchPanel'
import { TerminalPanel, refreshTerminalTheme } from './TerminalPanel'

const ENCODINGS: [Encoding, string][] = [
  ['utf8', 'UTF-8'],
  ['utf8bom', 'UTF-8 with BOM'],
  ['utf16le', 'UTF-16 LE'],
  ['utf16be', 'UTF-16 BE'],
  ['latin1', 'Western (Windows 1252)']
]

let allowClose = false

async function isFolder(p: string): Promise<boolean> {
  return (await window.facet.fs.stat(p))?.isDir ?? false
}

export default function EditorApp() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const launchFiles = useStore((s) => s.launch.files)
  const { root, tabs, activeId, side, sideWidth, preview } = useEditor()
  const active = tabs.find((t) => t.id === activeId) ?? null

  const gitStatus = useGit((s) => s.status)
  const repo = gitStatus?.state === 'repo' ? gitStatus : null

  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const shownId = useRef<string | null>(null)
  const [cursor, setCursor] = useState({ line: 1, col: 1, selected: 0 })
  const [markers, setMarkers] = useState({ errors: 0, warnings: 0 })
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const [searchFocus, setSearchFocus] = useState(0)
  const [termRequest, setTermRequest] = useState<{ cwd: string; n: number } | null>(null)
  const [recents, setRecents] = useState<{ folders: string[]; files: string[] }>({ folders: [], files: [] })

  const notify = useCallback((text: string, error = false) => setNotice({ text, error }), [])
  useEffect(() => setNotifier(notify), [notify])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), notice.error ? 7000 : 3500)
    return () => clearTimeout(t)
  }, [notice])

  // ---------- folder ----------

  const openFolder = useCallback(async (dir: string) => {
    const s = useEditor.getState()
    if (s.root && s.root.toLowerCase() !== dir.toLowerCase()) {
      window.facet.openApp('editor', [dir]) // another folder: its own window, like VS Code
      return
    }
    s.setRoot(dir)
    void refreshGit()
    resetTree()
    invalidateFileList()
    window.facet.editor.watch(dir)
    window.facet.editor.recents({ folder: dir }).then(setRecents)
  }, [])

  const openPaths = useCallback(
    async (paths: string[]) => {
      for (const p of paths) {
        if (await isFolder(p)) await openFolder(p)
        else await openFile(p)
      }
    },
    [openFolder]
  )

  const pickFolder = async (): Promise<void> => {
    const [dir] = await window.facet.fs.pick({ folders: true })
    if (dir) openFolder(dir)
  }
  const pickFiles = async (): Promise<void> => {
    const files = await window.facet.fs.pick({ multi: true })
    for (const f of files) await openFile(f)
  }

  useEffect(() => {
    window.facet.editor.recents().then(setRecents)
    if (launchFiles.length) openPaths(launchFiles)
    return window.facet.onOpenFiles(openPaths)
  }, [launchFiles, openPaths])

  useEffect(
    () =>
      window.facet.editor.onChanged((paths) => {
        refreshTree(paths)
        invalidateFileList()
        onDiskChanges(paths)
        refreshGitSoon()
      }),
    []
  )

  // Commits made in the terminal or another program, and changes made while Devora was in the background.
  useEffect(() => {
    const off = window.facet.git.onChanged(refreshGitSoon)
    window.addEventListener('focus', refreshGitSoon)
    return () => {
      off()
      window.removeEventListener('focus', refreshGitSoon)
    }
  }, [])

  // ---------- Monaco ----------

  useEffect(() => {
    if (!host.current) return
    applyTheme()
    const s = useStore.getState().settings
    const e = monaco.editor.create(host.current, {
      model: null,
      automaticLayout: true,
      fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
      fontLigatures: true,
      fontSize: s.editorFontSize,
      wordWrap: s.editorWordWrap ? 'on' : 'off',
      minimap: { enabled: s.editorMinimap },
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on',
      cursorBlinking: 'smooth',
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active', indentation: true },
      renderWhitespace: 'selection',
      stickyScroll: { enabled: true },
      padding: { top: 8 },
      mouseWheelZoom: true,
      linkedEditing: true,
      formatOnPaste: false,
      fixedOverflowWidgets: true,
      'semanticHighlighting.enabled': true
    })
    editor.current = e
    setEditor(e)
    const subs = [
      e.onDidChangeCursorSelection((ev) => {
        const sel = ev.selection
        const model = e.getModel()
        setCursor({ line: sel.positionLineNumber, col: sel.positionColumn, selected: model ? model.getValueInRange(sel).length : 0 })
      }),
      monaco.editor.onDidChangeMarkers(() => countMarkers())
    ]
    return () => {
      subs.forEach((d) => d.dispose())
      setEditor(null)
      e.dispose()
    }
  }, [])

  const countMarkers = (): void => {
    const model = editor.current?.getModel()
    if (!model) return setMarkers({ errors: 0, warnings: 0 })
    const list = monaco.editor.getModelMarkers({ resource: model.uri })
    setMarkers({ errors: list.filter((m) => m.severity === monaco.MarkerSeverity.Error).length, warnings: list.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length })
  }

  // Show the active tab's document, keeping each tab's cursor and scroll.
  useEffect(() => {
    const e = editor.current
    if (!e) return
    if (shownId.current && shownId.current !== activeId) saveView(shownId.current)
    const doc = activeId ? getDoc(activeId) : undefined
    if (doc && e.getModel() !== doc.model) {
      e.setModel(doc.model)
      if (doc.view) e.restoreViewState(doc.view)
      e.focus()
    } else if (!doc) e.setModel(null)
    shownId.current = activeId
    countMarkers()
  }, [activeId, tabs.length])

  // Settings and theme changes.
  useEffect(() => {
    editor.current?.updateOptions({ fontSize: settings.editorFontSize, wordWrap: settings.editorWordWrap ? 'on' : 'off', minimap: { enabled: settings.editorMinimap } })
  }, [settings.editorFontSize, settings.editorWordWrap, settings.editorMinimap])
  useEffect(() => {
    // After the app has applied the new colors.
    const r = requestAnimationFrame(() => {
      applyTheme()
      refreshTerminalTheme()
    })
    return () => cancelAnimationFrame(r)
  }, [settings.theme, settings.accent])

  // ---------- window title & close guard ----------

  useEffect(() => {
    const parts = [active ? `${active.dirty ? '● ' : ''}${active.name}` : '', root ? baseName(root) : '', APPS.editor.name].filter(Boolean)
    document.title = parts.join(' — ')
  }, [active, root])

  // Closing the window with unsaved files: the main process holds the close and asks us.
  const anyUnsaved = tabs.some((t) => t.dirty)
  useEffect(() => window.facet.setCloseGuard(anyUnsaved), [anyUnsaved])
  useEffect(
    () =>
      window.facet.onCloseRequested(async () => {
        const n = useEditor.getState().tabs.filter((t) => t.dirty).length
        const choice = await ask(
          n === 1 ? 'Save changes before closing?' : `Save changes to ${n} files before closing?`,
          [{ label: n === 1 ? 'Save' : 'Save all', kind: 'primary' }, { label: "Don't save" }, { label: 'Cancel' }],
          "Your changes will be lost if you don't save them."
        )
        if (choice === 2) return
        if (choice === 0) {
          await saveAll()
          if (anyDirty()) return // something couldn't be saved
        }
        allowClose = true
        window.facet.setCloseGuard(false)
        window.facet.windowControl('close')
      }),
    []
  )
  // Reloading the window (Ctrl+R in developer tools) would also lose them.
  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent): void => {
      if (allowClose || !anyDirty()) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBefore)
    return () => window.removeEventListener('beforeunload', onBefore)
  }, [])

  // ---------- commands & keys ----------

  const fontSize = (delta: number): void => update({ editorFontSize: delta === 0 ? 14 : Math.max(8, Math.min(40, settings.editorFontSize + delta)) })
  const togglePreview = (): void => {
    if (active?.language !== 'markdown') return notify('The preview is for Markdown files.')
    useEditor.getState().setPreview(!preview)
  }
  const openTerminal = (cwd?: string): void => setTermRequest({ cwd: cwd ?? root ?? '', n: Date.now() })
  const showSearch = (): void => {
    useEditor.getState().setSide('search')
    setSearchFocus((n) => n + 1)
  }
  const run = (id: string): void => {
    editor.current?.focus()
    editor.current?.getAction(id)?.run()
  }

  useAppKeys((e) => {
    const k = e.key.toLowerCase()
    const ctrl = e.ctrlKey || e.metaKey
    const s = useEditor.getState()
    const backquote = e.code === 'Backquote'
    if (!ctrl && !e.altKey) return false
    if (ctrl && !e.shiftKey && !e.altKey && k === 's') active && save(active.id)
    else if (ctrl && e.shiftKey && k === 's') active && save(active.id, true)
    else if (ctrl && e.altKey && k === 's') saveAll()
    else if (ctrl && !e.shiftKey && k === 'n') newFile()
    else if (ctrl && e.shiftKey && k === 'n') window.facet.openWindow()
    else if (ctrl && !e.shiftKey && !e.altKey && k === 'o') pickFiles()
    else if (ctrl && e.altKey && k === 'o') pickFolder()
    else if (ctrl && !e.shiftKey && (k === 'p' || k === 'e')) s.setQuickOpen(true)
    else if (ctrl && e.shiftKey && k === 'f') showSearch()
    else if (ctrl && e.shiftKey && k === 'e') s.setSide('files')
    else if (ctrl && e.shiftKey && k === 'g') s.setSide('git')
    else if (ctrl && !e.shiftKey && k === 'b') s.setSide(s.side ? null : 'files')
    else if (ctrl && backquote && e.shiftKey) openTerminal()
    else if (ctrl && backquote) s.setPanel(!s.panelOpen)
    else if (ctrl && (k === 'w' || k === 'f4')) active && closeTab(active.id)
    else if (ctrl && k === 'tab') cycle(e.shiftKey ? -1 : 1)
    else if (ctrl && k === 'pagedown') cycle(1)
    else if (ctrl && k === 'pageup') cycle(-1)
    else if (e.altKey && !ctrl && /^[1-9]$/.test(k)) s.tabs[k === '9' ? s.tabs.length - 1 : Number(k) - 1] && s.activate(s.tabs[k === '9' ? s.tabs.length - 1 : Number(k) - 1].id)
    else if (ctrl && e.shiftKey && k === 'v') togglePreview()
    else if (ctrl && (k === '=' || k === '+')) fontSize(1)
    else if (ctrl && k === '-') fontSize(-1)
    else if (ctrl && k === '0') fontSize(0)
    else if (e.altKey && !ctrl && k === 'z') update({ editorWordWrap: !settings.editorWordWrap })
    else return false
    return true
  })

  const cycle = (step: number): void => {
    const s = useEditor.getState()
    if (!s.tabs.length) return
    const i = s.tabs.findIndex((t) => t.id === s.activeId)
    s.activate(s.tabs[(i + step + s.tabs.length) % s.tabs.length].id)
  }

  useEffect(() => {
    useStore.getState().setAppCommands([
      { id: 'quick-open', label: 'Go to file…', group: 'File', icon: Search, shortcut: 'Ctrl P', run: () => useEditor.getState().setQuickOpen(true) },
      { id: 'new-file', label: 'New file', group: 'File', icon: FilePlus, shortcut: 'Ctrl N', run: () => newFile() },
      { id: 'open-file', label: 'Open file…', group: 'File', icon: FolderOpen, shortcut: 'Ctrl O', run: pickFiles },
      { id: 'open-folder', label: 'Open folder…', group: 'File', icon: FolderOpen, shortcut: 'Ctrl Alt O', run: pickFolder },
      { id: 'save', label: 'Save', group: 'File', icon: Save, shortcut: 'Ctrl S', run: () => active && save(active.id) },
      { id: 'save-as', label: 'Save as…', group: 'File', icon: Save, shortcut: 'Ctrl Shift S', run: () => active && save(active.id, true) },
      { id: 'save-all', label: 'Save all', group: 'File', icon: SaveAll, shortcut: 'Ctrl Alt S', run: saveAll },
      { id: 'close-tab', label: 'Close editor', group: 'File', icon: X, shortcut: 'Ctrl W', run: () => active && closeTab(active.id) },
      { id: 'close-all', label: 'Close all editors', group: 'File', icon: X, run: () => closeAll() },
      { id: 'search', label: 'Search in files', group: 'View', icon: Search, shortcut: 'Ctrl Shift F', run: showSearch },
      { id: 'explorer', label: 'Show file explorer', group: 'View', icon: Files, shortcut: 'Ctrl Shift E', run: () => useEditor.getState().setSide('files') },
      { id: 'git', label: 'Show Git changes', group: 'View', icon: GitBranch, shortcut: 'Ctrl Shift G', run: () => useEditor.getState().setSide('git') },
      { id: 'sidebar', label: 'Toggle side bar', group: 'View', icon: PanelLeft, shortcut: 'Ctrl B', run: () => useEditor.getState().setSide(useEditor.getState().side ? null : 'files') },
      { id: 'terminal', label: 'Toggle terminal', group: 'View', icon: SquareTerminal, shortcut: 'Ctrl `', run: () => useEditor.getState().setPanel(!useEditor.getState().panelOpen) },
      { id: 'new-terminal', label: 'New terminal', group: 'View', icon: SquareTerminal, shortcut: 'Ctrl Shift `', run: () => openTerminal() },
      { id: 'preview', label: 'Toggle Markdown preview', group: 'View', icon: Eye, shortcut: 'Ctrl Shift V', run: togglePreview },
      { id: 'wrap', label: settings.editorWordWrap ? 'Turn off word wrap' : 'Turn on word wrap', group: 'View', icon: WrapText, shortcut: 'Alt Z', run: () => update({ editorWordWrap: !settings.editorWordWrap }) },
      { id: 'minimap', label: settings.editorMinimap ? 'Hide minimap' : 'Show minimap', group: 'View', icon: Columns2, run: () => update({ editorMinimap: !settings.editorMinimap }) },
      { id: 'format', label: 'Format document', group: 'Edit', icon: Type, shortcut: 'Shift Alt F', run: () => run('editor.action.formatDocument') },
      { id: 'monaco-commands', label: 'All editor commands…', group: 'Edit', icon: Keyboard, shortcut: 'F1', run: () => run('editor.action.quickCommand') },
      { id: 'goto-line', label: 'Go to line…', group: 'Edit', icon: Search, shortcut: 'Ctrl G', run: () => run('editor.action.gotoLine') },
      ...(root ? [{ id: 'reveal', label: 'Show folder in Explorer', group: 'File', icon: FolderOpen, run: () => void window.facet.fs.open(root) }] : []),
      ...recents.folders.slice(0, 8).map((f) => ({ id: `recent-${f}`, label: `Open recent: ${f}`, group: 'Recent folders', icon: FolderOpen, run: () => openFolder(f) }))
    ])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, root, recents, settings.editorWordWrap, settings.editorMinimap])

  // ---------- render ----------

  const isMarkdown = active?.language === 'markdown'
  const model = active ? getDoc(active.id)?.model : undefined
  const indent = model?.getOptions()

  return (
    <>
      <TitleBar showName={!root}>{root && <div className="editor-title" title={root}>{baseName(root)}</div>}</TitleBar>
      <main
        className="content devora"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDropCapture={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          e.stopPropagation()
          openPaths([...e.dataTransfer.files].map((f) => window.facet.fs.pathForFile(f)).filter(Boolean))
        }}
      >
        <div className="devora-body">
          <nav className="activity" aria-label="Views">
            <button className={`activity-btn${side === 'files' ? ' on' : ''}`} onClick={() => useEditor.getState().toggleSide('files')} title="Explorer (Ctrl+Shift+E)" aria-label="Explorer">
              <Files size={20} />
            </button>
            <button className={`activity-btn${side === 'search' ? ' on' : ''}`} onClick={() => (side === 'search' ? useEditor.getState().setSide(null) : showSearch())} title="Search (Ctrl+Shift+F)" aria-label="Search">
              <Search size={20} />
            </button>
            <button className={`activity-btn${side === 'git' ? ' on' : ''}`} onClick={() => useEditor.getState().toggleSide('git')} title="Git (Ctrl+Shift+G)" aria-label="Git">
              <GitBranch size={20} />
              {!!repo?.total && <span className="activity-badge">{repo.total > 99 ? '99+' : repo.total}</span>}
            </button>
            <button className="activity-btn" onClick={() => useEditor.getState().setPanel(!useEditor.getState().panelOpen)} title="Terminal (Ctrl+`)" aria-label="Terminal">
              <SquareTerminal size={20} />
            </button>
            <span className="spacer" />
            <button className="activity-btn" onClick={() => useStore.getState().setSettingsOpen(true)} title="Settings (Ctrl+,)" aria-label="Settings">
              <SettingsIcon size={20} />
            </button>
          </nav>

          {side && (
            <aside className="side" style={{ width: sideWidth }}>
              <div className="side-title">{side === 'files' ? 'Explorer' : side === 'git' ? 'Git' : 'Search'}</div>
              {side === 'files' || (side === 'git' && !root) ? (
                root ? (
                  <FileTree onTerminal={openTerminal} notify={notify} />
                ) : (
                  <div className="side-empty">
                    <p>No folder is open.</p>
                    <button className="btn primary" onClick={pickFolder}>
                      Open folder
                    </button>
                  </div>
                )
              ) : side === 'git' ? (
                <GitPanel />
              ) : (
                <SearchPanel focusKey={searchFocus} />
              )}
              <div
                className="side-resize"
                onPointerDown={(e) => {
                  const startX = e.clientX
                  const startW = sideWidth
                  const move = (ev: PointerEvent): void => useEditor.getState().setSideWidth(startW + ev.clientX - startX)
                  const up = (): void => {
                    window.removeEventListener('pointermove', move)
                    window.removeEventListener('pointerup', up)
                  }
                  window.addEventListener('pointermove', move)
                  window.addEventListener('pointerup', up)
                }}
              />
            </aside>
          )}

          <section className="editor-main">
            {tabs.length > 0 && <TabBar tabs={tabs} activeId={activeId} isMarkdown={isMarkdown} preview={preview} onPreview={togglePreview} />}
            {active?.conflict && <ConflictBar tab={active} />}
            <div className="editor-body">
              <div className="monaco-host" ref={host} style={{ display: active && !active.diff ? 'block' : 'none' }} />
              {active?.diff && <DiffView key={active.id} tab={active} />}
              {!active && <Welcome recents={recents} onFolder={pickFolder} onFile={pickFiles} openFolder={openFolder} />}
              {active && isMarkdown && preview && <MarkdownPreview tabId={active.id} path={active.path} />}
            </div>
            <TerminalPanel request={termRequest} />
          </section>
        </div>

        <footer className="status-bar">
          {root && <span className="status-item">{baseName(root)}</span>}
          {repo && (
            <button className="status-item" onClick={() => useEditor.getState().setSide('git')} title="Git: show changes and branches">
              <GitBranch size={12} /> {repo.branch || repo.commit.slice(0, 7)}
            </button>
          )}
          {repo && (repo.behind > 0 || repo.ahead > 0) && (
            <button
              className="status-item"
              onClick={() => (repo.behind ? (useEditor.getState().setSide('git'), void pull()) : useEditor.getState().setSide('git'))}
              title={repo.behind ? `Pull ${repo.behind} from the server` : `${repo.ahead} to push`}
            >
              {repo.behind > 0 && `↓${repo.behind} `}
              {repo.ahead > 0 && `↑${repo.ahead}`}
            </button>
          )}
          {active && !active.diff && (
            <>
              <button className="status-item" onClick={() => run('editor.action.marker.next')} title="Problems">
                <XCircle size={12} /> {markers.errors} <AlertTriangle size={12} /> {markers.warnings}
              </button>
              {notice && <span className={`status-item notice${notice.error ? ' error' : ''}`}>{notice.text}</span>}
              <span className="spacer" />
              <button className="status-item" onClick={() => run('editor.action.gotoLine')} title="Go to line (Ctrl+G)">
                Ln {cursor.line}, Col {cursor.col}
                {cursor.selected > 0 && ` (${cursor.selected} selected)`}
              </button>
              {indent && (
                <button className="status-item" onClick={() => run('editor.action.indentationToSpaces')} title="Indentation (click to convert tabs to spaces)">
                  {indent.insertSpaces ? 'Spaces' : 'Tab size'}: {indent.tabSize}
                </button>
              )}
              <Select
                className="status-item"
                aria-label="Encoding: changes how the file is saved"
                value={active.encoding}
                onChange={(v) => setEncoding(active.id, v)}
                options={ENCODINGS.map(([v, l]) => ({ value: v, label: l }))}
              />
              <button className="status-item" onClick={() => setEol(active.id, active.eol === 'CRLF' ? 'LF' : 'CRLF')} title="Line endings (click to switch)">
                {active.eol}
              </button>
              <Select
                className="status-item"
                aria-label="Language"
                maxHeight={420}
                value={active.language}
                onChange={(v) => setLanguage(active.id, v)}
                options={monaco.languages
                  .getLanguages()
                  .map((l) => ({ value: l.id, label: l.aliases?.[0] ?? l.id }))
                  .sort((a, b) => a.label.localeCompare(b.label))}
              />
            </>
          )}
          {(!active || active.diff) && notice && <span className={`status-item notice${notice.error ? ' error' : ''}`}>{notice.text}</span>}
        </footer>
      </main>
      <QuickOpen />
      <AskDialog />
    </>
  )
}

function TabBar({ tabs, activeId, isMarkdown, preview, onPreview }: { tabs: EditorTab[]; activeId: string | null; isMarkdown: boolean; preview: boolean; onPreview(): void }) {
  const [drag, setDrag] = useState<string | null>(null)
  const names = new Map<string, number>()
  for (const t of tabs) names.set(t.name, (names.get(t.name) ?? 0) + 1)
  return (
    <div className="editor-tabs" role="tablist" onDoubleClick={(e) => e.target === e.currentTarget && newFile()}>
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tab"
          aria-selected={t.id === activeId}
          className={`editor-tab${t.id === activeId ? ' active' : ''}${t.dirty ? ' dirty' : ''}${t.conflict === 'deleted' ? ' deleted' : ''}`}
          title={t.diff?.abs ?? t.path ?? t.name}
          draggable
          onMouseDown={(e) => e.button === 0 && useEditor.getState().activate(t.id)}
          onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
          onDragStart={() => setDrag(t.id)}
          onDragOver={(e) => {
            if (!drag) return
            e.preventDefault()
            useEditor.getState().moveTab(drag, t.id)
          }}
          onDragEnd={() => setDrag(null)}
        >
          <span className="editor-tab-name">{t.name}</span>
          {/* Same name twice: show the folder to tell them apart. */}
          {(names.get(t.name) ?? 0) > 1 && t.path && <span className="dim editor-tab-dir">{baseName(t.path.replace(/[\\/][^\\/]+$/, ''))}</span>}
          <button className="tab-close" aria-label={`Close ${t.name}`} onMouseDown={(e) => e.stopPropagation()} onClick={() => closeTab(t.id)}>
            <X size={13} className="close-x" />
            <span className="dirty-dot" />
          </button>
        </div>
      ))}
      <span className="spacer" />
      {isMarkdown && (
        <button className={`icon-btn small${preview ? ' pressed' : ''}`} onClick={onPreview} title="Markdown preview (Ctrl+Shift+V)" aria-label="Markdown preview" aria-pressed={preview}>
          <Eye size={15} />
        </button>
      )}
    </div>
  )
}

function ConflictBar({ tab }: { tab: EditorTab }) {
  return (
    <div className="conflict-bar" role="alert">
      <AlertTriangle size={15} />
      <span>{tab.conflict === 'deleted' ? 'This file was deleted on disk. Save to create it again.' : 'This file changed on disk while you had unsaved changes.'}</span>
      <span className="spacer" />
      {tab.conflict === 'changed' && (
        <>
          <button className="btn" onClick={() => resolveConflict(tab.id, false)}>
            Load the version on disk
          </button>
          <button className="btn primary" onClick={() => resolveConflict(tab.id, true)}>
            Keep mine
          </button>
        </>
      )}
      {tab.conflict === 'deleted' && (
        <button className="btn primary" onClick={() => save(tab.id)}>
          Save
        </button>
      )}
    </div>
  )
}

function Welcome(props: { recents: { folders: string[]; files: string[] }; onFolder(): void; onFile(): void; openFolder(p: string): void }) {
  const root = useEditor((s) => s.root)
  return (
    <div className="welcome">
      <AppIcon app="editor" size={76} tile />
      <h1>{APPS.editor.name}</h1>
      <p className="setting-hint">{APPS.editor.tagline}.</p>
      <div className="welcome-actions">
        <button className="btn primary" onClick={() => newFile()}>
          <FilePlus size={15} /> New file <kbd>Ctrl N</kbd>
        </button>
        <button className="btn" onClick={props.onFile}>
          <FolderOpen size={15} /> Open file <kbd>Ctrl O</kbd>
        </button>
        {!root && (
          <button className="btn" onClick={props.onFolder}>
            <FolderOpen size={15} /> Open folder <kbd>Ctrl Alt O</kbd>
          </button>
        )}
        {root && (
          <button className="btn" onClick={() => useEditor.getState().setQuickOpen(true)}>
            <Search size={15} /> Go to file <kbd>Ctrl P</kbd>
          </button>
        )}
      </div>
      {!root && props.recents.folders.length > 0 && (
        <div className="welcome-recents">
          <h3>Recent folders</h3>
          {props.recents.folders.slice(0, 6).map((f) => (
            <button key={f} className="recent-row" onClick={() => props.openFolder(f)} title={f}>
              <FolderOpen size={14} />
              <span className="recent-name">{baseName(f)}</span>
              <span className="dim">{f.replace(/[\\/][^\\/]+$/, '')}</span>
            </button>
          ))}
        </div>
      )}
      {props.recents.files.length > 0 && (
        <div className="welcome-recents">
          <h3>Recent files</h3>
          {props.recents.files.slice(0, 6).map((f) => (
            <button key={f} className="recent-row" onClick={() => openFile(f)} title={f}>
              <span className="recent-name">{baseName(f)}</span>
              <span className="dim">{f.replace(/[\\/][^\\/]+$/, '')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

