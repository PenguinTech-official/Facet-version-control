import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ClipboardPaste, Copy, Eraser, Scissors, TextSelect, Undo2 } from 'lucide-react'
import { Menu, type MenuEntry } from './Menu'

type Field = HTMLInputElement | HTMLTextAreaElement

const TEXT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'number', ''])
const isField = (el: EventTarget | null): el is Field =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type))

/**
 * Windows' text-box menu (Undo, Cut, Copy, Paste, Delete, Select all) for every text box in the window that has no
 * menu of its own. A form marked data-paste-go also gets "Paste and go", which pastes over the text and submits.
 * The field keeps its focus: whatever blurs on focus loss can check `relatedTarget.closest('.context-menu')`.
 */
export function TextFieldMenus() {
  const [menu, setMenu] = useState<{ x: number; y: number; field: Field } | null>(null)
  const fieldRef = useRef<Field | null>(null)

  useEffect(() => {
    const onMenu = (e: MouseEvent): void => {
      if (e.defaultPrevented || !isField(e.target) || e.target.disabled) return
      e.preventDefault()
      fieldRef.current = e.target
      setMenu({ x: e.clientX, y: e.clientY, field: e.target })
    }
    window.addEventListener('contextmenu', onMenu)
    return () => window.removeEventListener('contextmenu', onMenu)
  }, [])

  if (!menu) return null
  const f = menu.field
  const has = f.selectionStart !== null && f.selectionStart !== f.selectionEnd
  const editable = !f.readOnly
  // execCommand keeps the field's own undo history; the field has to have focus for it.
  const act = (cmd: string) => () => {
    f.focus()
    document.execCommand(cmd)
  }
  const form = f.form?.hasAttribute('data-paste-go') ? f.form : null
  const entries: MenuEntry[] = [
    ...(form && editable
      ? [
          {
            label: 'Paste and go',
            icon: ArrowRight,
            run: () => {
              f.focus()
              f.select()
              document.execCommand('paste')
              form.requestSubmit()
            }
          },
          null
        ]
      : []),
    { label: 'Undo', icon: Undo2, keys: 'Ctrl Z', disabled: !editable, run: act('undo') },
    null,
    { label: 'Cut', icon: Scissors, keys: 'Ctrl X', disabled: !has || !editable, run: act('cut') },
    { label: 'Copy', icon: Copy, keys: 'Ctrl C', disabled: !has, run: act('copy') },
    { label: 'Paste', icon: ClipboardPaste, keys: 'Ctrl V', disabled: !editable, run: act('paste') },
    { label: 'Delete', icon: Eraser, keys: 'Del', disabled: !has || !editable, run: act('delete') },
    null,
    { label: 'Select all', icon: TextSelect, keys: 'Ctrl A', disabled: !f.value, run: () => (f.focus(), f.select()) }
  ]
  return (
    <Menu
      x={menu.x}
      y={menu.y}
      label="Text"
      entries={entries}
      onClose={() => {
        setMenu(null)
        // Back to the field (the menu had the focus), unless an action already moved it on.
        requestAnimationFrame(() => fieldRef.current?.isConnected && document.activeElement === document.body && fieldRef.current.focus())
      }}
    />
  )
}
