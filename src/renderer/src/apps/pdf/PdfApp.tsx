import { useCallback, useEffect, useState } from 'react'
import { FileText, FolderOpen, FilePlus2, Globe, SquareArrowOutUpRight } from 'lucide-react'
import { formatSize } from '@shared/fs'
import { mediaUrl } from '@shared/media'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { TitleBar } from '../../components/TitleBar'
import { useStore } from '../../store'

/**
 * Docura, the PDF viewer: Chromium's own viewer (page list, zoom, find, rotate, print, forms) filling the window.
 * Each PDF opens in a window of its own; links in a PDF open in Auralis (see will-frame-navigate in the main process).
 */

const nameOf = (p: string): string => p.split(/[\\/]/).pop() ?? p

export default function PdfApp() {
  const launch = useStore((s) => s.launch)
  const [file, setFile] = useState<{ path: string; size: number } | null>(null)
  const [error, setError] = useState('')

  const show = useCallback(async (path: string) => {
    if (!/\.pdf$/i.test(path)) return setError(`${APPS.pdf.short} opens PDF files.`)
    const s = await window.facet.fs.stat(path)
    if (!s) return setError(`Can't find “${nameOf(path)}”.`)
    setError('')
    setFile({ path, size: s.size })
    window.facet.recent.add(path)
  }, [])

  useEffect(() => {
    if (launch.files[0]) void show(launch.files[0])
    // More PDFs from Windows: the first here if this window is empty, each other one in a window of its own.
    return window.facet.onOpenFiles((files) => files[0] && void show(files[0]))
  }, [launch.files, show])

  useEffect(() => {
    document.title = file ? `${nameOf(file.path)} — ${APPS.pdf.name}` : APPS.pdf.name
  }, [file])

  const pick = useCallback(async (): Promise<void> => {
    const [p] = await window.facet.fs.pick({ filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!p) return
    // A PDF is already open: the new one gets its own window.
    if (file) window.facet.openApp('pdf', [p])
    else void show(p)
  }, [file, show])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        void pick()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pick])

  return (
    <>
      <TitleBar />
      <main
        className="content pdf-app"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          const p = [...e.dataTransfer.files].map((f) => window.facet.fs.pathForFile(f)).find((x) => /\.pdf$/i.test(x))
          if (!p) return setError(`${APPS.pdf.short} opens PDF files.`)
          if (file) window.facet.openApp('pdf', [p])
          else void show(p)
        }}
      >
        {file ? (
          <div className="pdf-viewer standalone">
            <div className="pdf-bar">
              <FileText size={15} color={APPS.pdf.color} />
              <span className="pdf-name" title={file.path}>
                {nameOf(file.path)}
              </span>
              <span className="pdf-size">{formatSize(file.size)}</span>
              <span className="spacer" />
              <button className="tool-btn labeled" onClick={pick} title="Open another PDF (Ctrl+O)">
                <FilePlus2 size={15} /> Open
              </button>
              <button className="tool-btn labeled" onClick={() => window.facet.openApp('browser', [file.path])} title={`Open in ${APPS.browser.name}`}>
                <Globe size={15} /> {APPS.browser.short}
              </button>
              <button className="icon-btn" onClick={() => window.facet.fs.openWith(file.path)} aria-label="Open with another app" title="Open with another app">
                <SquareArrowOutUpRight size={16} />
              </button>
              <button className="icon-btn" onClick={() => window.facet.fs.showInFolder(file.path)} aria-label="Show in Windows Explorer" title="Show in Windows Explorer">
                <FolderOpen size={16} />
              </button>
            </div>
            {/* The full viewer: toolbar, page list, find (Ctrl+F) and print (Ctrl+P) are Chromium's own. */}
            <iframe key={file.path} className="pdf-frame" src={mediaUrl('file', file.path)} title={nameOf(file.path)} />
          </div>
        ) : (
          <div className="app-welcome">
            <AppIcon app="pdf" size={72} tile />
            <h1>{APPS.pdf.name}</h1>
            <p className="setting-hint">{APPS.pdf.tagline}. Drop a PDF here, or open one.</p>
            <div className="app-welcome-actions">
              <button className="btn primary" onClick={pick}>
                <FilePlus2 size={15} /> Open PDF
              </button>
            </div>
            {error && <p className="field-error">{error}</p>}
          </div>
        )}
      </main>
    </>
  )
}
