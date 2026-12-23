import { languageFor, type Encoding } from '@shared/editor'
import { useStore } from '../../store'
import { ask } from './dialog'
import { useEditor, type EditorTab } from './editorStore'
import { monaco } from './monaco'

/**
 * Open documents. Each tab has a Monaco model (the text, undo history, language) and,
 * once shown, a saved view state (cursor, scroll, folding) so switching tabs is instant.
 */

interface Doc {
  model: monaco.editor.ITextModel
  view: monaco.editor.ICodeEditorViewState | null
  /** Monaco's version id at the last save; the document is dirty when it differs. */
  savedVersion: number
  listener: monaco.IDisposable
}

const docs = new Map<string, Doc>()
let untitled = 0
let editorRef: monaco.editor.IStandaloneCodeEditor | null = null
let notify: (text: string, error?: boolean) => void = () => undefined

export const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p
const sameFile = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export function setEditor(e: monaco.editor.IStandaloneCodeEditor | null): void {
  editorRef = e
}
export const getEditor = (): monaco.editor.IStandaloneCodeEditor | null => editorRef
export function setNotifier(fn: typeof notify): void {
  notify = fn
}
export const getDoc = (id: string): Doc | undefined => docs.get(id)

function track(id: string, model: monaco.editor.ITextModel): Doc {
  const doc: Doc = {
    model,
    view: null,
    savedVersion: model.getAlternativeVersionId(),
    listener: model.onDidChangeContent(() => {
      const dirty = model.getAlternativeVersionId() !== doc.savedVersion
      const tab = useEditor.getState().tabs.find((t) => t.id === id)
      if (tab && tab.dirty !== dirty) useEditor.getState().updateTab(id, { dirty })
      if (dirty) scheduleAutoSave(id)
    })
  }
  docs.set(id, doc)
  return doc
}

/** Opens a file in a tab (or shows it if it's already open). Optionally moves the cursor to a line. */
export async function openFile(path: string, at?: { line: number; col?: number; len?: number }): Promise<boolean> {
  const s = useEditor.getState()
  const existing = s.tabs.find((t) => t.path && sameFile(t.path, path))
  if (existing) {
    s.activate(existing.id)
    if (at) reveal(at)
    return true
  }
  const r = await window.facet.editor.read(path)
  if (!r.ok) {
    if (r.binary || r.tooLarge) {
      const choice = await ask(r.error, [{ label: 'Open with default app', kind: 'primary' }, { label: 'Cancel' }], baseName(path))
      if (choice === 0) window.facet.fs.open(path)
    } else notify(r.error, true)
    return false
  }
  // It may have been opened while we were reading.
  const again = useEditor.getState().tabs.find((t) => t.path && sameFile(t.path, path))
  if (again) {
    useEditor.getState().activate(again.id)
    return true
  }
  const f = r.file
  const language = languageFor(baseName(path))
  const uri = monaco.Uri.file(path)
  monaco.editor.getModel(uri)?.dispose()
  const model = monaco.editor.createModel(f.text, language, uri)
  model.setEOL(f.eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF)
  applyIndent(model)
  const id = `f:${path}`
  track(id, model)
  useEditor.getState().addTab({ id, path, name: baseName(path), language, encoding: f.encoding, eol: f.eol, dirty: false, mtime: f.mtime })
  window.facet.editor.recents({ file: path })
  if (at) setTimeout(() => reveal(at), 0)
  return true
}

/** Uses the file's own indentation when it has one, otherwise the tab size from settings. */
function applyIndent(model: monaco.editor.ITextModel): void {
  model.detectIndentation(true, useStore.getState().settings.editorTabSize)
}

export function newFile(language = 'plaintext'): void {
  untitled++
  const id = `u:${untitled}`
  const model = monaco.editor.createModel('', language, monaco.Uri.parse(`untitled:Untitled-${untitled}`))
  model.updateOptions({ tabSize: useStore.getState().settings.editorTabSize, insertSpaces: true })
  track(id, model)
  useEditor.getState().addTab({
    id,
    path: null,
    name: `Untitled-${untitled}`,
    language,
    encoding: 'utf8',
    eol: navigator.userAgent.includes('Windows') ? 'CRLF' : 'LF',
    dirty: false,
    mtime: 0
  })
}

function reveal(at: { line: number; col?: number; len?: number }): void {
  const e = editorRef
  if (!e) return
  const col = at.col ?? 1
  e.setSelection(new monaco.Selection(at.line, col, at.line, col + (at.len ?? 0)))
  e.revealLineInCenterIfOutsideViewport(at.line)
  e.focus()
}

const tabOf = (id: string): EditorTab | undefined => useEditor.getState().tabs.find((t) => t.id === id)

/** Saves a tab; asks for a name first if it's new (or `as` is set). Returns false if it wasn't saved. */
export async function save(id: string, as = false): Promise<boolean> {
  const tab = tabOf(id)
  const doc = docs.get(id)
  if (!tab || !doc) return false
  let path = tab.path
  if (!path || as) {
    const root = useEditor.getState().root
    path = await window.facet.editor.saveDialog(tab.path ?? (root ? `${root}\\${tab.name}` : tab.name))
    if (!path) return false
  }
  const r = await window.facet.editor.write(path, doc.model.getValue(), tab.encoding)
  if (!r.ok) {
    notify(`Couldn't save ${tab.name}: ${r.error}`, true)
    return false
  }
  if (r.encoding) {
    useEditor.getState().updateTab(id, { encoding: r.encoding })
    notify(`${tab.name} was saved as UTF-8: its old encoding can't hold some of the characters.`)
  }
  doc.savedVersion = doc.model.getAlternativeVersionId()
  if (path !== tab.path) {
    // A new name: move the text into a model with the new address (so language features follow the file).
    const language = languageFor(baseName(path))
    const model = monaco.editor.createModel(doc.model.getValue(), language, monaco.Uri.file(path))
    model.setEOL(doc.model.getEndOfLineSequence())
    const view = editorRef?.getModel() === doc.model ? editorRef.saveViewState() : doc.view
    doc.listener.dispose()
    doc.model.dispose()
    docs.delete(id)
    const newId = `f:${path}`
    const nd = track(newId, model)
    nd.view = view
    const s = useEditor.getState()
    const old = s.tabs.find((t) => t.path && sameFile(t.path, path!) && t.id !== id)
    if (old) closeNow(old.id)
    useEditor.setState({
      tabs: useEditor.getState().tabs.map((t) => (t.id === id ? { ...t, id: newId, path, name: baseName(path!), language, dirty: false, mtime: r.mtime, conflict: undefined } : t)),
      activeId: useEditor.getState().activeId === id ? newId : useEditor.getState().activeId
    })
    window.facet.editor.recents({ file: path })
  } else {
    useEditor.getState().updateTab(id, { dirty: false, mtime: r.mtime, conflict: undefined })
  }
  return true
}

export async function saveAll(): Promise<void> {
  for (const t of useEditor.getState().tabs) if (t.dirty) await save(t.id)
}

function closeNow(id: string): void {
  const doc = docs.get(id)
  if (doc) {
    doc.listener.dispose()
    doc.model.dispose()
    docs.delete(id)
  }
  useEditor.getState().removeTab(id)
}

/** Closes a tab, asking to save unsaved changes first. Returns false if the user cancelled. */
export async function closeTab(id: string): Promise<boolean> {
  const tab = tabOf(id)
  if (!tab) return true
  if (tab.dirty) {
    useEditor.getState().activate(id)
    const choice = await ask(`Save changes to ${tab.name}?`, [{ label: 'Save', kind: 'primary' }, { label: "Don't save" }, { label: 'Cancel' }], "Your changes will be lost if you don't save them.")
    if (choice === 2) return false
    if (choice === 0 && !(await save(id))) return false
  }
  closeNow(id)
  return true
}

export async function closeAll(except?: string): Promise<boolean> {
  for (const t of [...useEditor.getState().tabs]) {
    if (t.id === except) continue
    if (!(await closeTab(t.id))) return false
  }
  return true
}

/** Puts the text from disk into the document, as one undoable edit. */
async function reload(id: string): Promise<void> {
  const tab = tabOf(id)
  const doc = docs.get(id)
  if (!tab?.path || !doc) return
  const r = await window.facet.editor.read(tab.path)
  if (!r.ok) return
  if (r.file.text !== doc.model.getValue()) {
    doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: r.file.text }], () => null)
  }
  doc.savedVersion = doc.model.getAlternativeVersionId()
  useEditor.getState().updateTab(id, { dirty: false, mtime: r.file.mtime, encoding: r.file.encoding, conflict: undefined })
}

export async function resolveConflict(id: string, keepMine: boolean): Promise<void> {
  if (keepMine) {
    useEditor.getState().updateTab(id, { conflict: undefined, mtime: Date.now() })
    return
  }
  await reload(id)
}

/** Called when files change on disk: quietly reload clean documents, flag the ones with unsaved edits. */
export async function onDiskChanges(paths: string[]): Promise<void> {
  const tabs = useEditor.getState().tabs
  for (const p of paths) {
    const tab = tabs.find((t) => t.path && sameFile(t.path, p))
    if (!tab) continue
    const exists = await window.facet.fs.exists(p)
    if (!exists) {
      // Keep the text and mark it unsaved, so closing asks before it's gone for good.
      const doc = docs.get(tab.id)
      if (doc) doc.savedVersion = -1
      useEditor.getState().updateTab(tab.id, { conflict: 'deleted', dirty: true })
      continue
    }
    const st = await window.facet.fs.stat(p)
    if (!st || Math.abs(st.modified - tab.mtime) < 2) continue // our own save
    if (tab.dirty) useEditor.getState().updateTab(tab.id, { conflict: 'changed' })
    else await reload(tab.id)
  }
}

// ---------- auto save ----------

const autoTimers = new Map<string, NodeJS.Timeout>()
function scheduleAutoSave(id: string): void {
  if (!useStore.getState().settings.editorAutoSave) return
  clearTimeout(autoTimers.get(id))
  autoTimers.set(
    id,
    setTimeout(() => {
      autoTimers.delete(id)
      const tab = tabOf(id)
      if (tab?.path && tab.dirty && !tab.conflict) save(id)
    }, 1000)
  )
}

// ---------- document settings ----------

export function setEol(id: string, eol: 'LF' | 'CRLF'): void {
  const doc = docs.get(id)
  if (!doc) return
  doc.model.pushEOL(eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF)
  useEditor.getState().updateTab(id, { eol })
}

export function setEncoding(id: string, encoding: Encoding): void {
  const doc = docs.get(id)
  if (!doc) return
  useEditor.getState().updateTab(id, { encoding, dirty: true })
  doc.savedVersion = -1 // saving is needed to write the new encoding
}

export function setLanguage(id: string, language: string): void {
  const doc = docs.get(id)
  if (!doc) return
  monaco.editor.setModelLanguage(doc.model, language)
  useEditor.getState().updateTab(id, { language })
}

/** Keeps view state per document when switching tabs. */
export function saveView(id: string | null): void {
  if (!id || !editorRef) return
  const doc = docs.get(id)
  if (doc && editorRef.getModel() === doc.model) doc.view = editorRef.saveViewState()
}

export const anyDirty = (): boolean => useEditor.getState().tabs.some((t) => t.dirty)
