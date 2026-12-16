import { useEffect, useRef } from 'react'
import { create } from 'zustand'

interface Ask {
  title: string
  message?: string
  /** First button is the default (Enter); the last one is used for Escape. */
  buttons: { label: string; kind?: 'primary' | 'danger' }[]
  resolve(index: number): void
}

const useAsk = create<{ current: Ask | null }>(() => ({ current: null }))

/** Shows a small dialog and resolves with the index of the button pressed. */
export function ask(title: string, buttons: Ask['buttons'], message?: string): Promise<number> {
  return new Promise((resolve) => {
    useAsk.setState({
      current: {
        title,
        message,
        buttons,
        resolve: (i) => {
          useAsk.setState({ current: null })
          resolve(i)
        }
      }
    })
  })
}

export function AskDialog() {
  const a = useAsk((s) => s.current)
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => first.current?.focus(), [a])
  if (!a) return null
  return (
    <div className="modal-backdrop" onMouseDown={() => a.resolve(a.buttons.length - 1)}>
      <div
        className="modal"
        role="alertdialog"
        aria-label={a.title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            a.resolve(a.buttons.length - 1)
          }
        }}
      >
        <h3>{a.title}</h3>
        {a.message && <p className="setting-hint">{a.message}</p>}
        <div className="modal-actions">
          {a.buttons.map((b, i) => (
            <button key={b.label} ref={i === 0 ? first : undefined} className={`btn${b.kind ? ' ' + b.kind : ''}`} onClick={() => a.resolve(i)}>
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
