import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'

/**
 * Facet's right-click menu: grouped items with icons and shortcuts, submenus (hover or Right arrow), and an
 * optional row of icon buttons (cut, copy, paste, rename, delete). Arrows, Enter, Esc and Left work like Windows.
 */

export interface MenuAction {
  label: string
  icon?: LucideIcon
  /** shift: the item was clicked with Shift held (Delete then asks to delete permanently). */
  run?: (how: { shift: boolean }) => void
  keys?: string
  danger?: boolean
  disabled?: boolean
  /** Opens a submenu instead of running. */
  sub?: MenuEntry[]
}

/** A row of icon buttons; label is the tooltip. */
export interface MenuTools {
  tools: (Required<Pick<MenuAction, 'label' | 'icon' | 'run'>> & Pick<MenuAction, 'danger' | 'keys'>)[]
}

export type MenuEntry = MenuAction | MenuTools | null

const isTools = (e: MenuEntry): e is MenuTools => !!e && 'tools' in e

/** Drops separators at the ends and doubled ones (left by items that weren't added). */
function tidy(entries: MenuEntry[]): MenuEntry[] {
  const out: MenuEntry[] = []
  for (const e of entries) {
    if (e === null && (out.length === 0 || out[out.length - 1] === null)) continue
    if (isTools(e) && !e.tools.length) continue
    if (e && !isTools(e) && e.sub && !tidy(e.sub).length) continue
    out.push(e)
  }
  while (out.length && out[out.length - 1] === null) out.pop()
  return out
}

interface PanelProps {
  entries: MenuEntry[]
  x: number
  y: number
  /** Where the parent item is (a submenu flips to the left if there's no room on the right). */
  parent?: DOMRect
  onClose: () => void
  /** For a submenu: go back to the parent (Left arrow / Esc). */
  onBack?: () => void
  focusFirst?: boolean
  label?: string
}

function Panel({ entries, x, y, parent, onClose, onBack, focusFirst, label }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y, ready: false })
  const [openSub, setOpenSub] = useState<{ index: number; rect: DOMRect; focus: boolean } | null>(null)
  /** The submenu's parent rect: the item's height, the whole panel's width. */
  const subRect = (item: HTMLElement): DOMRect => {
    const p = ref.current?.getBoundingClientRect()
    const r = item.getBoundingClientRect()
    return p ? new DOMRect(p.left, r.top, p.width, r.height) : r
  }
  const hoverTimer = useRef<number>(0)
  const list = tidy(entries)

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    let nx = x
    if (nx + r.width > window.innerWidth - 6) nx = parent ? parent.left - r.width - 4 : window.innerWidth - r.width - 6
    const ny = Math.max(6, Math.min(y, window.innerHeight - r.height - 6))
    setPos({ x: Math.max(6, nx), y: ny, ready: true })
  }, [x, y, parent])

  useEffect(() => {
    if (!pos.ready) return
    if (focusFirst) ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
    else if (!parent) ref.current?.focus({ preventScroll: true }) // keys go to the menu, not the file list
  }, [focusFirst, pos.ready, parent])

  useEffect(() => () => window.clearTimeout(hoverTimer.current), [])

  const items = (): HTMLElement[] => [...(ref.current?.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]:not(:disabled), :scope > .menu-tools > [role="menuitem"]') ?? [])]

  const onKey = (e: React.KeyboardEvent): void => {
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const k = e.key
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      const n = all.length
      all[(at + (k === 'ArrowDown' ? 1 : -1) + n) % n]?.focus()
    } else if (k === 'Home') all[0]?.focus()
    else if (k === 'End') all[all.length - 1]?.focus()
    else if (k === 'Enter' || k === ' ') {
      if (at >= 0) all[at].click()
    }
    else if (k === 'Escape' || (k === 'ArrowLeft' && onBack)) {
      if (onBack) onBack()
      else onClose()
    } else if (k === 'ArrowRight') {
      const i = Number((document.activeElement as HTMLElement)?.dataset.sub)
      if (!Number.isNaN(i)) setOpenSub({ index: i, rect: subRect(document.activeElement as HTMLElement), focus: true })
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  const run = (a: { run?: (how: { shift: boolean }) => void }, shift = false): void => {
    onClose()
    a.run?.({ shift })
  }

  return (
    <>
      <div
        ref={ref}
        className="context-menu"
        role="menu"
        tabIndex={-1}
        aria-label={label}
        style={{ left: pos.x, top: pos.y, visibility: pos.ready ? undefined : 'hidden' }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={onKey}
      >
        {list.map((e, i) => {
          if (e === null) return <div key={`sep${i}`} className="menu-sep" />
          if (isTools(e))
            return (
              <div key={`tools${i}`} className="menu-tools">
                {e.tools.map((t) => (
                  <button
                    key={t.label}
                    role="menuitem"
                    className={`menu-tool${t.danger ? ' danger' : ''}`}
                    aria-label={t.label}
                    title={t.keys ? `${t.label} (${t.keys})` : t.label}
                    onMouseEnter={() => setOpenSub(null)}
                    onClick={(ev) => run(t, ev.shiftKey)}
                  >
                    <t.icon size={16} />
                  </button>
                ))}
              </div>
            )
          const Icon = e.icon
          const hasSub = !!e.sub
          return (
            <button
              key={e.label}
              role="menuitem"
              aria-haspopup={hasSub || undefined}
              aria-expanded={hasSub ? openSub?.index === i : undefined}
              data-sub={hasSub ? i : undefined}
              disabled={e.disabled}
              className={`menu-item${e.danger ? ' danger' : ''}${openSub?.index === i ? ' open' : ''}`}
              onMouseEnter={(ev) => {
                window.clearTimeout(hoverTimer.current)
                const rect = subRect(ev.currentTarget)
                // A short delay, so moving the mouse across items doesn't flash every submenu.
                hoverTimer.current = window.setTimeout(() => setOpenSub(hasSub ? { index: i, rect, focus: false } : null), hasSub ? 120 : 200)
              }}
              onClick={(ev) => (hasSub ? setOpenSub({ index: i, rect: subRect(ev.currentTarget), focus: true }) : run(e, ev.shiftKey))}
            >
              {Icon ? <Icon size={15} /> : <span className="menu-icon-gap" />}
              <span>{e.label}</span>
              {e.keys && <kbd>{e.keys}</kbd>}
              {hasSub && <ChevronRight size={14} className="menu-chevron" />}
            </button>
          )
        })}
      </div>
      {openSub && (() => {
        const e = list[openSub.index]
        if (!e || isTools(e) || !e.sub) return null
        return (
          <Panel
            key={openSub.index}
            entries={e.sub}
            x={openSub.rect.right + 4}
            y={openSub.rect.top - 6}
            parent={openSub.rect}
            label={e.label}
            onClose={onClose}
            focusFirst={openSub.focus}
            onBack={() => {
              setOpenSub(null)
              ref.current?.querySelector<HTMLElement>(`[data-sub="${openSub.index}"]`)?.focus()
            }}
          />
        )
      })()}
    </>
  )
}

/** A context menu at (x, y); closes on a click elsewhere, Esc, the window losing focus or resizing. */
export function Menu({ entries, x, y, onClose, label }: { entries: MenuEntry[]; x: number; y: number; onClose: () => void; label?: string }) {
  useEffect(() => {
    const close = (): void => onClose()
    const down = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest?.('.context-menu')) onClose()
    }
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('mousedown', down)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('mousedown', down)
    }
  }, [onClose])
  return <Panel entries={entries} x={x} y={y} onClose={onClose} label={label} focusFirst={false} />
}
