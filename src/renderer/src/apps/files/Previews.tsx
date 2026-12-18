import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { formatSize, type FileEntry } from '@shared/fs'
import { KIND_COLOR, KIND_ICON, kindOf } from './fileTypes'

/**
 * Previews for files that had none: archives as a folder tree (option A), and anything else as text or, when it
 * isn't text, as bytes (offset, hex, characters).
 */

const byName = (a: FileEntry, b: FileEntry): number => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true }))

/** Counts what's in the archive (stops at 20,000 items, so a huge one still answers quickly). */
async function measure(root: string): Promise<{ files: number; folders: number; size: number; more: boolean }> {
  const out = { files: 0, folders: 0, size: 0, more: false }
  const queue = [root]
  while (queue.length) {
    if (out.files + out.folders > 20_000) {
      out.more = true
      break
    }
    const r = await window.facet.fs.list(queue.shift()!)
    for (const e of r.entries ?? []) {
      if (e.isDir) {
        out.folders++
        queue.push(e.path)
      } else {
        out.files++
        out.size += e.size
      }
    }
  }
  return out
}

function TreeRows({ dir, depth }: { dir: string; depth: number }) {
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  useEffect(() => {
    let live = true
    void window.facet.fs.list(dir).then((r) => live && setEntries([...(r.entries ?? [])].sort(byName)))
    return () => {
      live = false
    }
  }, [dir])
  if (!entries) return <div className="atree-row dim" style={{ paddingLeft: 10 + depth * 16 }}>…</div>
  const shown = entries.slice(0, 500)
  return (
    <>
      {shown.map((e) => {
        const kind = kindOf(e)
        const Icon = KIND_ICON[kind]
        const isOpen = !!open[e.path]
        return (
          <div key={e.path}>
            <button
              className="atree-row"
              style={{ paddingLeft: 10 + depth * 16 }}
              onClick={() => e.isDir && setOpen((o) => ({ ...o, [e.path]: !isOpen }))}
              aria-expanded={e.isDir ? isOpen : undefined}
            >
              <span className="atree-chev">{e.isDir ? isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}</span>
              <Icon size={14} color={KIND_COLOR[kind]} />
              <span className="atree-name">{e.name}</span>
              <span className="atree-size">{e.isDir ? '' : formatSize(e.size)}</span>
            </button>
            {e.isDir && isOpen && <TreeRows dir={e.path} depth={depth + 1} />}
          </div>
        )
      })}
      {entries.length > shown.length && (
        <div className="atree-row dim" style={{ paddingLeft: 10 + depth * 16 }}>
          and {(entries.length - shown.length).toLocaleString()} more…
        </div>
      )}
    </>
  )
}

/** What's inside an archive, as folders you can open. */
export function ArchiveTree({ path, archiveSize, compact }: { path: string; archiveSize: number; compact?: boolean }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof measure>> | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setInfo(null)
    setError('')
    void window.facet.fs.list(path).then((r) => {
      if (!live) return
      if (r.error) return setError(r.error)
      void measure(path).then((m) => live && setInfo(m))
    })
    return () => {
      live = false
    }
  }, [path])
  if (error) return <div className="atree-error">{error}</div>
  const saved = info && info.size > 0 && archiveSize > 0 ? Math.round((1 - archiveSize / info.size) * 100) : null
  return (
    <div className={`atree${compact ? ' compact' : ''}`}>
      <div className="atree-head">
        {info ? (
          <>
            {info.files.toLocaleString()}
            {info.more ? '+' : ''} files{info.folders ? ` in ${info.folders.toLocaleString()} folders` : ''} · {formatSize(info.size)} unpacked
            {saved !== null && saved > 0 ? ` · ${formatSize(archiveSize)} packed (${saved}% smaller)` : ''}
          </>
        ) : (
          'Reading the archive…'
        )}
      </div>
      <div className="atree-body" role="tree">
        <TreeRows dir={path} depth={0} />
      </div>
    </div>
  )
}

/** Text that's really bytes: zeros, or lots of control characters. */
export function looksBinary(text: string): boolean {
  const sample = text.slice(0, 4096)
  if (sample.includes('\u0000')) return true
  let odd = 0
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i)
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffd) odd++
  }
  return odd > sample.length * 0.1
}

/** Offset, 16 bytes in hex, and the same bytes as characters. */
export function HexView({ path, compact }: { path: string; compact?: boolean }) {
  const [bytes, setBytes] = useState<Uint8Array | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    setBytes(undefined)
    void window.facet.vexa.readBytes(path, compact ? 1024 : 8192).then((b) => live && setBytes(b))
    return () => {
      live = false
    }
  }, [path, compact])
  if (bytes === undefined) return <div className="hex-view dim">…</div>
  if (!bytes) return <div className="hex-view dim">Can't read this file.</div>
  const rows: string[] = []
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = Array.from(bytes.subarray(i, i + 16))
    const hex = chunk.map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ')
    const chars = chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '·')).join('')
    rows.push(compact ? `${hex}  ${chars}` : `${i.toString(16).padStart(8, '0')}  ${hex}  ${chars}`)
  }
  return (
    <pre className={`hex-view${compact ? ' compact' : ''}`}>
      {rows.join('\n')}
      {bytes.length >= (compact ? 1024 : 8192) ? '\n…' : ''}
    </pre>
  )
}
