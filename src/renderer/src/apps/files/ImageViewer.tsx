import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Scan,
  SquareArrowOutUpRight,
  Trash2,
  X
} from 'lucide-react'
import { formatSize, type FileEntry } from '@shared/fs'
import { mediaUrl } from '@shared/media'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { moduleKeys } from '../../hooks/useShortcuts'

/** Chromium decodes these itself; the rest (TIFF, HEIC...) come through Windows' own image decoders. */
const NATIVE = ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']
const MIN_ZOOM = 0.02
const MAX_ZOOM = 32
const SLIDE_MS = 3500
/** Filmstrip: only this many thumbnails either side of the current one are rendered, so big folders stay fast. */
const STRIP_SPAN = 40

interface Props {
  /** Every image in the folder, in the order shown. */
  images: FileEntry[]
  index: number
  /** A real file for an entry (inside an archive: extracted); null if that failed. */
  resolve(e: FileEntry): Promise<string | null>
  inArchive: boolean
  onIndex(i: number): void
  onClose(): void
  onOpenDefault(e: FileEntry): void
  /** Moves the image to the Recycle Bin (not inside archives); permanently = Shift was held and the user confirmed. */
  onDelete?(e: FileEntry, permanently: boolean): void
  /** Inside Vexa: opens the image in Lumora, the image viewer app. */
  onPopOut?(e: FileEntry): void
  /** Lumora: the viewer is the whole window (no "back to the folder", Esc only leaves full screen). */
  standalone?: boolean
}

interface View {
  /** null = fit to the window */
  zoom: number | null
  x: number
  y: number
  rotate: number
}
const FIT: View = { zoom: null, x: 0, y: 0, rotate: 0 }

export function ImageViewer({ images, index, resolve, inArchive, onIndex, onClose, onOpenDefault, onDelete, onPopOut, standalone }: Props) {
  const entry = images[index]
  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [view, setView] = useState<View>(FIT)
  const [playing, setPlaying] = useState(false)
  const [chrome, setChrome] = useState(true)
  /** Shift+Delete / Shift-click: asks before deleting the image for good. */
  const [askForever, setAskForever] = useState<FileEntry | null>(null)
  const del = (e: FileEntry, shift: boolean): void => (shift ? setAskForever(e) : onDelete?.(e, false))
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  /** Real paths already resolved (archives extract once). */
  const realCache = useRef(new Map<string, string>())

  const go = useCallback((i: number) => onIndex(Math.max(0, Math.min(images.length - 1, i))), [images.length, onIndex])

  // ---------- loading ----------

  const urlFor = useCallback(
    (real: string, e: FileEntry): string => (NATIVE.includes(e.ext) ? mediaUrl('file', real) : mediaUrl('thumb', real, { s: 2560 })),
    []
  )

  // The parent passes a new function on every render; only the latest matters, and it must not reload the image.
  const resolveRef = useRef(resolve)
  resolveRef.current = resolve
  const realOf = useCallback(
    async (e: FileEntry): Promise<string | null> => {
      const known = realCache.current.get(e.path)
      if (known) return known
      const p = inArchive ? await resolveRef.current(e) : e.path
      if (p) realCache.current.set(e.path, p)
      return p
    },
    [inArchive]
  )

  useEffect(() => {
    if (!entry) return
    let cancelled = false
    setFailed(false)
    setNatural(null)
    setView(FIT)
    realOf(entry).then((p) => {
      if (cancelled) return
      if (!p) return setFailed(true)
      setSrc(urlFor(p, entry))
    })
    // Load the neighbours ahead, so the next image shows at once (not inside archives: that would extract them).
    if (!inArchive) {
      for (const n of [images[index + 1], images[index - 1]]) {
        if (n) new Image().src = urlFor(n.path, n)
      }
    }
    return () => {
      cancelled = true
    }
  }, [entry, index, images, inArchive, realOf, urlFor])

  // ---------- size ----------

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setBox({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  const turned = view.rotate % 180 !== 0
  const fit = useMemo(() => {
    if (!natural || !box.w || !box.h) return 1
    const w = turned ? natural.h : natural.w
    const h = turned ? natural.w : natural.h
    return Math.min(1, (box.w - 32) / w, (box.h - 32) / h) // never blow small images up
  }, [natural, box, turned])
  const scale = view.zoom ?? fit
  const fitRef = useRef(fit)
  fitRef.current = fit

  /**
   * Zoom to `z` (a number, or a function of the current zoom), keeping the point under (px, py)
   * (relative to the stage centre) where it is. Functional, so quick key repeats add up.
   */
  const zoomTo = useCallback(
    (z: number | ((current: number) => number), px = 0, py = 0) => {
      setView((v) => {
        const from = v.zoom ?? fitRef.current
        const to = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, typeof z === 'function' ? z(from) : z))
        const k = to / from
        return { ...v, zoom: to, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
      })
    },
    []
  )
  const zoomBy = (factor: number, px = 0, py = 0): void => zoomTo((z) => z * factor, px, py)

  // ---------- slideshow ----------

  useEffect(() => {
    if (!playing) return
    const t = setTimeout(() => (index < images.length - 1 ? go(index + 1) : setPlaying(false)), SLIDE_MS)
    return () => clearTimeout(t)
  }, [playing, index, images.length, go])

  // Hide the bars while the slideshow runs and the mouse rests.
  useEffect(() => {
    if (!playing) return setChrome(true)
    let t = setTimeout(() => setChrome(false), 1500)
    const wake = (): void => {
      setChrome(true)
      clearTimeout(t)
      t = setTimeout(() => setChrome(false), 1500)
    }
    window.addEventListener('mousemove', wake)
    return () => {
      clearTimeout(t)
      window.removeEventListener('mousemove', wake)
    }
  }, [playing])

  const fullscreen = (): void => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void rootRef.current?.requestFullscreen()
  }

  // ---------- keys ----------

  // Layout effect: the handler is current before any key can arrive after a render.
  useLayoutEffect(() => {
    const h = (e: KeyboardEvent): boolean => {
      const k = e.key
      const ctrl = e.ctrlKey || e.metaKey
      // The "delete permanently?" question has the keys (Enter on its focused button, Esc cancels).
      if (askForever) {
        if (k === 'Escape') setAskForever(null)
        return k === 'Escape'
      }
      if (k === 'Escape') {
        if (document.fullscreenElement) void document.exitFullscreen()
        else if (!standalone) onClose()
      } else if (!standalone && (k === 'Backspace' || (e.altKey && (k === 'ArrowLeft' || k === 'ArrowUp')))) onClose()
      else if (k === 'ArrowRight' || k === 'PageDown') go(index + 1)
      else if (k === 'ArrowLeft' || k === 'PageUp') go(index - 1)
      else if (k === 'Home') go(0)
      else if (k === 'End') go(images.length - 1)
      else if (k === ' ') setPlaying((p) => !p)
      else if (k === '+' || k === '=' || (ctrl && k === '=')) zoomBy(1.25)
      else if (k === '-' || k === '_' || (ctrl && k === '-')) zoomBy(0.8)
      else if (k === '0' || (ctrl && k === '0')) setView((v) => ({ ...FIT, rotate: v.rotate }))
      else if (k === '1') zoomTo(1)
      else if (k.toLowerCase() === 'r') setView((v) => ({ ...v, x: 0, y: 0, rotate: (v.rotate + (e.shiftKey ? 270 : 90)) % 360 }))
      else if (k.toLowerCase() === 'f' || k === 'F11') fullscreen()
      else if (k === 'Delete' && onDelete && entry) del(entry, e.shiftKey)
      else if (k === 'Enter' && entry) onOpenDefault(entry)
      else return false
      return true
    }
    moduleKeys.current = h
    return () => {
      if (moduleKeys.current === h) moduleKeys.current = null
    }
  })

  // ---------- mouse ----------

  const onWheel = (e: React.WheelEvent): void => {
    const r = stageRef.current!.getBoundingClientRect()
    const px = e.clientX - r.left - r.width / 2
    const py = e.clientY - r.top - r.height / 2
    zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, px, py)
  }

  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0 || view.zoom === null) return
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }))
  }
  const onPointerUp = (): void => {
    drag.current = null
  }
  const onDoubleClick = (e: React.MouseEvent): void => {
    if (view.zoom !== null) return setView((v) => ({ ...FIT, rotate: v.rotate }))
    const r = stageRef.current!.getBoundingClientRect()
    zoomTo(Math.max(1, fit * 2), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2)
  }

  if (!entry) return null
  const stripFrom = Math.max(0, index - STRIP_SPAN)
  const strip = images.slice(stripFrom, index + STRIP_SPAN + 1)

  return (
    <div ref={rootRef} className={`image-viewer${chrome ? '' : ' bare'}${standalone ? ' standalone' : ''}`} role="dialog" aria-label={entry.name}>
      <div className="iv-bar">
        {!standalone && (
          <button className="icon-btn" onClick={onClose} aria-label="Back to the folder (Esc)" title="Back to the folder (Esc)">
            <ArrowLeft size={16} />
          </button>
        )}
        <span className="iv-name" title={entry.path}>
          {entry.name}
        </span>
        <span className="iv-meta">
          {index + 1} / {images.length}
          {/* Windows-decoded images (TIFF, HEIC) arrive resized: their real size isn't known */}
          {natural && src?.includes('/file/') && ` · ${natural.w} × ${natural.h}`}
          {entry.size > 0 && ` · ${formatSize(entry.size)}`}
        </span>
        <span className="spacer" />
        <button className="icon-btn" onClick={() => zoomBy(0.8)} aria-label="Zoom out (-)" title="Zoom out (-)">
          <Minus size={16} />
        </button>
        <button className="iv-zoom" onClick={() => (view.zoom === null ? zoomTo(1) : setView((v) => ({ ...FIT, rotate: v.rotate })))} title={view.zoom === null ? 'Actual size (1)' : 'Fit to window (0)'}>
          {Math.round(scale * 100)}%
        </button>
        <button className="icon-btn" onClick={() => zoomBy(1.25)} aria-label="Zoom in (+)" title="Zoom in (+)">
          <Plus size={16} />
        </button>
        <button className="icon-btn" onClick={() => setView((v) => ({ ...FIT, rotate: v.rotate }))} aria-label="Fit to window (0)" title="Fit to window (0)">
          <Scan size={16} />
        </button>
        <span className="toolbar-sep" />
        <button className="icon-btn" onClick={() => setView((v) => ({ ...v, x: 0, y: 0, rotate: (v.rotate + 270) % 360 }))} aria-label="Rotate left (Shift+R)" title="Rotate left (Shift+R)">
          <RotateCcw size={16} />
        </button>
        <button className="icon-btn" onClick={() => setView((v) => ({ ...v, x: 0, y: 0, rotate: (v.rotate + 90) % 360 }))} aria-label="Rotate right (R)" title="Rotate right (R)">
          <RotateCw size={16} />
        </button>
        <button className={`icon-btn${playing ? ' pressed' : ''}`} onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Stop slideshow (Space)' : 'Slideshow (Space)'} title={playing ? 'Stop slideshow (Space)' : 'Slideshow (Space)'}>
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <button className="icon-btn" onClick={fullscreen} aria-label="Full screen (F)" title="Full screen (F)">
          <Maximize2 size={16} />
        </button>
        <span className="toolbar-sep" />
        {onPopOut && (
          <button className="tool-btn labeled" onClick={() => onPopOut(entry)} title={`Open in ${APPS.images.name}`}>
            <AppIcon app="images" size={15} /> Open in {APPS.images.short}
          </button>
        )}
        <button
          className="icon-btn"
          onClick={() => onOpenDefault(entry)}
          aria-label={standalone ? 'Open with another app (Enter)' : 'Open with default app (Enter)'}
          title={standalone ? 'Open with another app (Enter)' : 'Open with default app (Enter)'}
        >
          <SquareArrowOutUpRight size={16} />
        </button>
        {onDelete && (
          <button className="icon-btn" onClick={(ev) => del(entry, ev.shiftKey)} aria-label="Move to Recycle Bin (Delete)" title="Move to Recycle Bin (Delete) · Shift-click to delete permanently">
            <Trash2 size={16} />
          </button>
        )}
        {askForever && (
          <div className="modal-backdrop" onClick={() => setAskForever(null)} onKeyDown={(ev) => ev.stopPropagation()}>
            <div className="modal" role="alertdialog" aria-label="Delete permanently" onClick={(ev) => ev.stopPropagation()}>
              <h3>Permanently delete “{askForever.name}”?</h3>
              <p className="setting-hint">It skips the Recycle Bin and can't be restored.</p>
              <div className="modal-actions">
                <button className="btn" autoFocus onClick={() => setAskForever(null)}>
                  Cancel
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    onDelete?.(askForever, true)
                    setAskForever(null)
                  }}
                >
                  Delete permanently
                </button>
              </div>
            </div>
          </div>
        )}
        {!standalone && (
          <button className="icon-btn" onClick={onClose} aria-label="Close (Esc)" title="Close (Esc)">
            <X size={16} />
          </button>
        )}
      </div>

      <div
        ref={stageRef}
        className={`iv-stage${view.zoom !== null ? ' zoomed' : ''}`}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        {failed ? (
          <div className="iv-failed">
            <ImageOff size={40} />
            <p>{standalone ? APPS.images.short : APPS.files.short} can't show this image.</p>
            <button className="btn" onClick={() => onOpenDefault(entry)}>
              <SquareArrowOutUpRight size={14} /> {standalone ? 'Open with another app' : 'Open with default app'}
            </button>
          </div>
        ) : (
          src && (
            <img
              key={src}
              className="iv-image"
              src={src}
              alt={entry.name}
              draggable={false}
              decoding="async"
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              onError={() => {
                // Chromium can't decode it (a CMYK JPEG, a broken file...): try Windows' decoder before giving up.
                if (src.includes('/file/')) setSrc(src.replace('/file/', '/thumb/') + '&s=2560')
                else setFailed(true)
              }}
              style={
                natural
                  ? {
                      width: natural.w,
                      height: natural.h,
                      transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) rotate(${view.rotate}deg) scale(${scale})`,
                      imageRendering: scale >= 3 ? 'pixelated' : undefined
                    }
                  : { opacity: 0 }
              }
            />
          )
        )}
        {index > 0 && (
          <button className="iv-nav prev" onClick={() => go(index - 1)} aria-label="Previous image (Left)" title="Previous image (←)">
            <ChevronLeft size={28} />
          </button>
        )}
        {index < images.length - 1 && (
          <button className="iv-nav next" onClick={() => go(index + 1)} aria-label="Next image (Right)" title="Next image (→)">
            <ChevronRight size={28} />
          </button>
        )}
      </div>

      {images.length > 1 && (
        <div className="iv-strip" role="listbox" aria-label="Images in this folder">
          {strip.map((img, i) => {
            const at = stripFrom + i
            return (
              <button
                key={img.path}
                role="option"
                aria-selected={at === index}
                className={`iv-thumb${at === index ? ' on' : ''}`}
                onClick={() => go(at)}
                title={img.name}
                ref={at === index ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'center' }) : undefined}
              >
                {inArchive ? (
                  <span className="iv-thumb-name">{img.name}</span>
                ) : (
                  <img
                    src={mediaUrl('thumb', img.path, { s: 96 })}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')}
                  />
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
