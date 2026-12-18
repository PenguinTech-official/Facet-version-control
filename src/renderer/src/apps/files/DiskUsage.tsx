import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, FolderOpen, RotateCw, Square, Trash2, X } from 'lucide-react'
import { formatSize } from '@shared/fs'
import type { UsageNode, UsageProgress } from '@shared/vexa'
import { Menu } from '../../components/Menu'

/**
 * "Show what takes space" (option A, a treemap): each block is a file or folder, sized by the space it takes.
 * Big folders show their own biggest items inside. Click a folder to go into it; right-click to open it in Vexa or
 * send it to the Recycle Bin. The scan counts everything under the folder, a few levels kept for the map.
 */

const HUES = [252, 168, 18, 330, 205, 40, 110, 285]
const MIN_LABEL_W = 70
const MIN_LABEL_H = 34

interface Box<T> {
  item: T
  x: number
  y: number
  w: number
  h: number
}

/** Squarified treemap: rows of blocks as close to square as they can be. Items biggest first. */
function squarify<T extends { size: number }>(items: T[], x: number, y: number, w: number, h: number): Box<T>[] {
  const out: Box<T>[] = []
  const total = items.reduce((n, i) => n + i.size, 0)
  if (!total || w < 1 || h < 1) return out
  const scale = (w * h) / total
  let rest = items.filter((i) => i.size > 0).map((item) => ({ item, area: item.size * scale }))
  const worst = (row: { area: number }[], side: number): number => {
    const sum = row.reduce((n, r) => n + r.area, 0)
    const max = Math.max(...row.map((r) => r.area))
    const min = Math.min(...row.map((r) => r.area))
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min))
  }
  while (rest.length) {
    const side = Math.min(w, h)
    let row = [rest[0]]
    let best = worst(row, side)
    let k = 1
    for (; k < rest.length; k++) {
      const next = [...row, rest[k]]
      const s = worst(next, side)
      if (s > best) break
      row = next
      best = s
    }
    rest = rest.slice(k)
    const sum = row.reduce((n, r) => n + r.area, 0)
    const thick = sum / side
    let off = 0
    for (const r of row) {
      const len = r.area / thick
      out.push(w >= h ? { item: r.item, x, y: y + off, w: thick, h: len } : { item: r.item, x: x + off, y, w: len, h: thick })
      off += len
    }
    if (w >= h) {
      x += thick
      w -= thick
    } else {
      y += thick
      h -= thick
    }
  }
  return out
}

type Block = UsageNode & { other?: number }

/** A folder's blocks: its biggest items, then "N smaller items" for the rest. */
function blocksOf(n: UsageNode): Block[] {
  const list: Block[] = [...(n.children ?? [])]
  if (n.rest) list.push({ name: 'Smaller items', path: '', size: n.rest, isDir: false, files: 0, other: n.rest })
  return list
}

export function DiskUsage({ root, onClose, onOpen, onTrash }: { root: string; onClose(): void; onOpen(p: string): void; onTrash(p: string): Promise<boolean> }) {
  /** Folders gone into: the first is the one scanned. */
  const [stack, setStack] = useState<UsageNode[]>([])
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<UsageProgress | null>(null)
  const [scanning, setScanning] = useState(false)
  const [hover, setHover] = useState<Block | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; node: Block } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  /** root: start over; push: go into a folder; replace: count the shown folder again. */
  const scan = async (p: string, mode: 'root' | 'push' | 'replace'): Promise<void> => {
    setScanning(true)
    setError('')
    setProgress(null)
    const r = await window.facet.vexa.usage(p)
    setScanning(false)
    if ('error' in r) return setError(r.error)
    setStack((s) => (mode === 'root' ? [r] : mode === 'push' ? [...s, r] : [...s.slice(0, -1), r]))
  }

  useEffect(() => {
    const off = window.facet.vexa.onScanProgress(setProgress)
    void scan(root, 'root')
    return () => {
      off()
      window.facet.vexa.cancelScan()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root])

  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (menu) setMenu(null)
        else onClose()
      } else if (e.key === 'Backspace' && stack.length > 1) setStack((s) => s.slice(0, -1))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, stack.length, menu])

  const node = stack[stack.length - 1]
  const goInto = (b: Block): void => {
    if (!b.isDir || b.other !== undefined) return
    // Kept from the scan: instant; deeper down: counted now.
    if (b.children) setStack((s) => [...s, b])
    else void scan(b.path, 'push')
  }

  const boxes = node ? squarify(blocksOf(node), 0, 0, size.w, size.h) : []

  const remove = async (b: Block): Promise<void> => {
    if (!(await onTrash(b.path))) return
    // Take it out of the map (and out of every folder above it).
    setStack((s) =>
      s.map((n) => {
        const cut = (x: UsageNode): UsageNode => {
          if (!x.children) return x
          const inside = b.path.toLowerCase().startsWith(x.path.toLowerCase())
          if (!inside) return x
          return { ...x, size: x.size - b.size, children: x.children.filter((c) => c.path !== b.path).map(cut) }
        }
        return cut(n)
      })
    )
  }

  return (
    <div className="usage" role="dialog" aria-label="What takes space">
      <div className="usage-bar">
        <button className="tool-btn" disabled={stack.length < 2} onClick={() => setStack((s) => s.slice(0, -1))} aria-label="Back (Backspace)" title="Back (Backspace)">
          <ArrowLeft size={16} />
        </button>
        <div className="usage-crumbs">
          {stack.map((n, i) => (
            <span key={n.path} className="usage-crumb">
              {i > 0 && <ChevronRight size={12} />}
              <button onClick={() => setStack((s) => s.slice(0, i + 1))}>{n.name}</button>
            </span>
          ))}
        </div>
        <span className="usage-total">
          {node && !scanning ? `${formatSize(node.size)} · ${node.files.toLocaleString()} files` : ''}
        </span>
        {scanning ? (
          <button className="btn" onClick={() => window.facet.vexa.cancelScan()}>
            <Square size={12} /> Stop
          </button>
        ) : (
          <button className="tool-btn" onClick={() => node && void scan(node.path, 'replace')} aria-label="Count again" title="Count again">
            <RotateCw size={15} />
          </button>
        )}
        <button className="tool-btn" onClick={onClose} aria-label="Close (Esc)" title="Close (Esc)">
          <X size={16} />
        </button>
      </div>
      <div className="usage-map" ref={boxRef} onMouseLeave={() => setHover(null)}>
        {scanning && (
          <div className="usage-scanning">
            <div className="spinner" />
            <div>Counting… {progress ? `${progress.files.toLocaleString()} files · ${formatSize(progress.bytes)}` : ''}</div>
            {progress && <div className="usage-current">{progress.current}</div>}
          </div>
        )}
        {!scanning && error && <div className="usage-scanning">{error}</div>}
        {!scanning &&
          !error &&
          boxes.map((b, i) => {
            const hue = HUES[i % HUES.length]
            const inner = b.item.isDir && b.item.children && b.w > 60 && b.h > 60 ? squarify(blocksOf(b.item), 3, 20, b.w - 6, b.h - 23) : []
            return (
              <div
                key={b.item.path || `rest${i}`}
                className={`usage-block${b.item.isDir ? ' dir' : ''}${b.item.other !== undefined ? ' other' : ''}`}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, ['--hue' as string]: hue }}
                onMouseEnter={() => setHover(b.item)}
                onClick={() => goInto(b.item)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  if (b.item.other === undefined) setMenu({ x: e.clientX, y: e.clientY, node: b.item })
                }}
              >
                {b.w > MIN_LABEL_W && b.h > MIN_LABEL_H - 14 && (
                  <span className="usage-label">
                    <b>{b.item.name}</b> {formatSize(b.item.size)}
                  </span>
                )}
                {inner.map((c, k) => (
                  <div
                    key={c.item.path || `r${k}`}
                    className="usage-inner"
                    style={{ left: c.x, top: c.y, width: c.w, height: c.h }}
                    onMouseEnter={(e) => {
                      e.stopPropagation()
                      setHover(c.item)
                    }}
                    onMouseLeave={() => setHover(b.item)}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (c.item.isDir && c.item.other === undefined) {
                        setStack((s) => [...s, b.item])
                        goInto(c.item)
                      } else goInto(b.item)
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      if (c.item.other === undefined) setMenu({ x: e.clientX, y: e.clientY, node: c.item })
                    }}
                  >
                    {c.w > MIN_LABEL_W && c.h > MIN_LABEL_H && <span className="usage-label small">{c.item.name}</span>}
                  </div>
                ))}
              </div>
            )
          })}
      </div>
      <div className="usage-foot">
        {hover ? (
          <>
            <b>{hover.other !== undefined ? 'Smaller items' : hover.name}</b>
            <span>{formatSize(hover.size)}</span>
            {node && node.size > 0 && <span>{Math.round((hover.size / node.size) * 1000) / 10}% of {node.name}</span>}
            {hover.isDir && hover.other === undefined && <span>{hover.files.toLocaleString()} files · click to go in</span>}
          </>
        ) : (
          <span>Point at a block to see what it is. Right-click to open or delete it.</span>
        )}
      </div>
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          label={menu.node.name}
          onClose={() => setMenu(null)}
          entries={[
            ...(menu.node.isDir ? [{ label: 'Go in', icon: ChevronRight, run: () => goInto(menu.node) }] : []),
            { label: menu.node.isDir ? 'Open in Vexa' : 'Show in Vexa', icon: FolderOpen, run: () => onOpen(menu.node.isDir ? menu.node.path : menu.node.path.replace(/[\\/][^\\/]*$/, '')) },
            null,
            { label: 'Move to Recycle Bin', icon: Trash2, danger: true, run: () => void remove(menu.node) }
          ]}
        />
      )}
    </div>
  )
}
