import { useEffect, useRef, useState } from 'react'
import { Columns2, FileText, Rows3 } from 'lucide-react'
import { languageFor } from '@shared/editor'
import { useStore } from '../../store'
import { baseName, openFile } from './documents'
import { useEditor, type EditorTab } from './editorStore'
import { useGit } from './gitStore'
import { monaco } from './monaco'

let sideBySide = true

/** A changed file: the old version on the left, the new one on the right. For reading; "Open file" is for editing. */
export function DiffView({ tab }: { tab: EditorTab }) {
  const d = tab.diff!
  const root = useEditor((s) => s.root)
  const version = useGit((s) => s.version)
  const fontSize = useStore((s) => s.settings.editorFontSize)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const [note, setNote] = useState('')
  const [split, setSplit] = useState(sideBySide)

  useEffect(() => {
    const e = monaco.editor.createDiffEditor(host.current!, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: true,
      renderSideBySideInlineBreakpoint: 560,
      hideUnchangedRegions: { enabled: true },
      ignoreTrimWhitespace: false,
      fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
      fontLigatures: true,
      minimap: { enabled: false },
      padding: { top: 8 },
      fixedOverflowWidgets: true
    })
    editor.current = e
    const lang = languageFor(baseName(d.abs))
    const models = { original: monaco.editor.createModel('', lang), modified: monaco.editor.createModel('', lang) }
    e.setModel(models)
    return () => {
      e.setModel(null)
      models.original.dispose()
      models.modified.dispose()
      e.dispose()
      editor.current = null
    }
  }, [d.abs])

  useEffect(() => {
    if (!root) return
    let live = true
    void window.facet.git.diff(root, d.path, d.staged, d.from).then((r) => {
      const m = editor.current?.getModel()
      if (!live || !m) return
      setNote(r.note ?? (r.before === r.after ? 'There are no changes left here.' : r.before.replace(/\r\n/g, '\n') === r.after.replace(/\r\n/g, '\n') ? 'Only the line endings changed.' : ''))
      if (m.original.getValue() !== r.before) m.original.setValue(r.before)
      if (m.modified.getValue() !== r.after) m.modified.setValue(r.after)
    })
    return () => {
      live = false
    }
  }, [root, d.path, d.staged, d.from, d.abs, version])

  useEffect(() => editor.current?.updateOptions({ fontSize, renderSideBySide: split }), [fontSize, split, d.abs])

  return (
    <div className="diff-view">
      <div className="diff-head">
        <span className="diff-path" title={d.abs}>
          {d.path}
        </span>
        <span className="dim">{d.staged ? 'Last commit → ready to commit' : 'Before → now'}</span>
        <span className="spacer" />
        <button className="icon-btn small" title={split ? 'Show in one column' : 'Show side by side'} aria-label={split ? 'Show in one column' : 'Show side by side'} onClick={() => setSplit((sideBySide = !split))}>
          {split ? <Rows3 size={15} /> : <Columns2 size={15} />}
        </button>
        <button className="btn" onClick={() => void openFile(d.abs)}>
          <FileText size={14} /> Open file
        </button>
      </div>
      {note && <div className="diff-note">{note}</div>}
      <div className="diff-host" ref={host} />
    </div>
  )
}
