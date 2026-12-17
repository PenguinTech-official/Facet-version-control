import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, ImagePlus } from 'lucide-react'
import type { FileEntry } from '@shared/fs'
import { IMAGE_EXTS, isImage } from '@shared/media'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { TitleBar } from '../../components/TitleBar'
import { useStore } from '../../store'
import { ImageViewer } from '../files/ImageViewer'

/**
 * Lumora, the image viewer: one image fills the window, and the arrows (or the filmstrip) go through the other
 * images in its folder. Vexa opens images inside itself; Lumora is what Windows opens them with.
 */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '') || p
const nameOf = (p: string): string => p.split(/[\\/]/).pop() ?? p

/** Every image in the file's folder (sorted like Vexa), and where the file is among them. */
async function folderImages(file: string): Promise<{ list: FileEntry[]; index: number }> {
  const res = await window.facet.fs.list(dirOf(file), true)
  const list = res.entries.filter((e) => !e.isDir && isImage(e.path)).sort((a, b) => collator.compare(a.name, b.name))
  const index = list.findIndex((e) => e.path.toLowerCase() === file.toLowerCase())
  if (index >= 0) return { list, index }
  // A file the folder listing doesn't show (a hidden file, a temporary copy): just that one.
  const s = await window.facet.fs.stat(file)
  const ext = nameOf(file).split('.').pop()?.toLowerCase() ?? ''
  const one: FileEntry = { name: nameOf(file), path: file, isDir: false, size: s?.size ?? 0, modified: s?.modified ?? 0, created: s?.created ?? 0, ext, hidden: false, isLink: false }
  return { list: [one], index: 0 }
}

export default function ImagesApp() {
  const launch = useStore((s) => s.launch)
  const [state, setState] = useState<{ list: FileEntry[]; index: number } | null>(null)
  const [notice, setNotice] = useState('')

  const show = useCallback(async (file: string) => {
    if (!isImage(file)) return setNotice(`${APPS.images.short} opens images (${IMAGE_EXTS.join(', ')}).`)
    setNotice('')
    setState(await folderImages(file))
    window.facet.recent.add(file)
  }, [])

  useEffect(() => {
    if (launch.files[0]) void show(launch.files[0])
    return window.facet.onOpenFiles((files) => files[0] && void show(files[0]))
  }, [launch.files, show])

  const entry = state?.list[state.index]
  useEffect(() => {
    document.title = entry ? `${entry.name} — ${APPS.images.name}` : APPS.images.name
  }, [entry])

  const pick = async (): Promise<void> => {
    const [file] = await window.facet.fs.pick({ filters: [{ name: 'Images', extensions: IMAGE_EXTS }] })
    if (file) void show(file)
  }

  // Ctrl+O opens another image; dropping one onto the window too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        void pick()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <>
      <TitleBar />
      <main
        className="content images-app"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          const f = e.dataTransfer.files[0]
          if (f) void show(window.facet.fs.pathForFile(f))
        }}
      >
        {state && entry ? (
          <ImageViewer
            standalone
            images={state.list}
            index={state.index}
            inArchive={false}
            resolve={async (e) => e.path}
            onIndex={(i) => setState((s) => s && { ...s, index: i })}
            onClose={() => window.facet.windowControl('close')}
            // Lumora may be the default app for images: "default" would open it again, so offer Windows' list instead.
            onOpenDefault={(e) => window.facet.fs.openWith(e.path)}
            onShowInExplorer={(e) => window.facet.fs.showInFolder(e.path)}
            onDelete={async (e) => {
              const r = await window.facet.fs.trash([e.path])
              if (!r.ok) return setNotice(r.error)
              setState((s) => {
                if (!s) return s
                const list = s.list.filter((x) => x.path !== e.path)
                return list.length ? { list, index: Math.min(s.index, list.length - 1) } : null
              })
            }}
          />
        ) : (
          <div className="app-welcome">
            <AppIcon app="images" size={72} tile />
            <h1>{APPS.images.name}</h1>
            <p className="setting-hint">{APPS.images.tagline}. Drop an image here, or open one.</p>
            <div className="app-welcome-actions">
              <button className="btn primary" onClick={pick}>
                <ImagePlus size={15} /> Open image
              </button>
              <button className="btn" onClick={() => window.facet.openApp('files', [launch.files[0] ? dirOf(launch.files[0]) : ''].filter(Boolean))}>
                <FolderOpen size={15} /> Browse in {APPS.files.short}
              </button>
            </div>
            {notice && <p className="field-error">{notice}</p>}
          </div>
        )}
      </main>
    </>
  )
}
