import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

/**
 * A dropdown drawn by Facet in the app's theme (native <select> lists are drawn by Windows, white in dark mode).
 * Keyboard like a native one: arrows, Home/End, Enter/Space, Esc, and typing jumps to an option.
 */

export interface SelectOption<T> {
  value: T
  label: string
  /** Muted text on the right ("best", "needs WinRAR"). */
  hint?: string
  disabled?: boolean
}

interface Props<T> {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  'aria-label'?: string
  className?: string
  /** Long lists (languages): taller popup. */
  maxHeight?: number
}

export function Select<T extends string | number>({ value, options, onChange, disabled, className, maxHeight = 300, ...rest }: Props<T>) {
  const [open, setOpen] = useState(false)
  const [hot, setHot] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const current = options.find((o) => o.value === value)

  const place = (): void => {
    const r = button.current?.getBoundingClientRect()
    if (!r) return
    const below = window.innerHeight - r.bottom
    const up = below < Math.min(maxHeight, options.length * 30 + 10) && r.top > below
    setPos({ left: r.left, top: up ? r.top - 4 : r.bottom + 4, width: r.width, up })
  }

  const show = (): void => {
    if (disabled) return
    place()
    setHot(Math.max(0, options.findIndex((o) => o.value === value)))
    setOpen(true)
  }

  const pick = (i: number): void => {
    const o = options[i]
    if (!o || o.disabled) return
    setOpen(false)
    button.current?.focus()
    if (o.value !== value) onChange(o.value)
  }

  // Close on a click elsewhere, scrolling outside or the window losing focus.
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent): void => {
      if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false)
    }
    const scroll = (e: Event): void => {
      if (!list.current?.contains(e.target as Node)) setOpen(false)
    }
    const blur = (): void => setOpen(false)
    window.addEventListener('mousedown', down, true)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', blur)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', blur)
    }
  }, [open])

  // Keep the highlighted option in view.
  useLayoutEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-i="${hot}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, hot])

  const step = (from: number, dir: 1 | -1): number => {
    for (let i = from + dir; i >= 0 && i < options.length; i += dir) if (!options[i].disabled) return i
    return from
  }

  const onKey = (e: React.KeyboardEvent): void => {
    const k = e.key
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ' || (k === 'ArrowDown' && e.altKey)) {
        e.preventDefault()
        show()
      }
      return
    }
    if (k === 'Escape' || k === 'Tab') {
      if (k === 'Escape') e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if (k === 'ArrowDown') setHot((h) => step(h, 1))
    else if (k === 'ArrowUp') setHot((h) => step(h, -1))
    else if (k === 'Home') setHot(step(-1, 1))
    else if (k === 'End') setHot(step(options.length, -1))
    else if (k === 'PageDown') setHot((h) => Math.min(options.length - 1, h + 8))
    else if (k === 'PageUp') setHot((h) => Math.max(0, h - 8))
    else if (k === 'Enter' || k === ' ') pick(hot)
    else if (k.length === 1 && !e.ctrlKey && !e.altKey) {
      // Type to find: "py" jumps to Python.
      const now = Date.now()
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + k.toLowerCase(), at: now }
      const t = typed.current.text
      const i = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(t))
      if (i >= 0) setHot(i)
    } else return
    e.preventDefault()
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`select${open ? ' open' : ''}${className ? ` ${className}` : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={rest['aria-label']}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
      >
        <span className="select-value">{current?.label ?? ''}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={list}
            className={`select-list${pos.up ? ' up' : ''}`}
            role="listbox"
            style={{ left: pos.left, minWidth: pos.width, maxHeight, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {options.map((o, i) => (
              <div
                key={String(o.value)}
                data-i={i}
                role="option"
                aria-selected={o.value === value}
                aria-disabled={o.disabled}
                className={`select-option${i === hot ? ' hot' : ''}${o.disabled ? ' disabled' : ''}`}
                onMouseEnter={() => !o.disabled && setHot(i)}
                onClick={() => pick(i)}
              >
                <span className="select-check">{o.value === value && <Check size={14} />}</span>
                <span className="select-label">{o.label}</span>
                {o.hint && <span className="select-hint">{o.hint}</span>}
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}
