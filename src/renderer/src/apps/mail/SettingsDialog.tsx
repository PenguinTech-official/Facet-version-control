import { useEffect, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import { Bold, Image as ImageIcon, Italic, KeyRound, Link2, Plus, RemoveFormatting, Settings2, Signature as SignatureIcon, Trash2, Underline } from 'lucide-react'
import type { Account, MailSettings, Signature } from '@shared/mail'
import { Select } from '../../components/Select'

/**
 * Elaris' settings: the signature library (named signatures with simple formatting and a logo), which one each
 * account uses for new mail and for replies, and how much mail is kept on this PC for reading offline.
 */

/** A logo bigger than this is refused: it goes inside every message sent. */
const MAX_IMAGE = 200 * 1024

const OFFLINE_CHOICES = [
  { value: '0', label: 'Only messages I open' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 3 months' },
  { value: '365', label: 'Last year' }
]

/** Signature HTML made safe: formatting, links and pasted images only. */
export function cleanSignature(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['b', 'strong', 'i', 'em', 'u', 'a', 'br', 'div', 'p', 'span', 'img', 'font', 'small', 'big'],
    ALLOWED_ATTR: ['href', 'src', 'alt', 'width', 'height', 'style', 'color', 'size', 'face'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i
  })
}

const newId = (): string => Math.random().toString(36).slice(2, 10)

export function SettingsDialog({ accounts, onAccounts, onClose, onSignIn }: { accounts: Account[]; onAccounts(list: Account[]): void; onClose(): void; onSignIn(): void }) {
  const [sigs, setSigs] = useState<Signature[] | null>(null)
  const [current, setCurrent] = useState('')
  const [settings, setSettings] = useState<MailSettings | null>(null)
  const [defaults, setDefaults] = useState<Record<string, { signatureNew: string; signatureReply: string }>>(() =>
    Object.fromEntries(accounts.map((a) => [a.id, { signatureNew: a.signatureNew ?? '', signatureReply: a.signatureReply ?? '' }]))
  )
  const [error, setError] = useState('')
  const editor = useRef<HTMLDivElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  /** The link being added (null: no link field), and the selection it goes on. */
  const [link, setLink] = useState<string | null>(null)
  const saved = useRef<Range | null>(null)

  useEffect(() => {
    void window.facet.mail.signatures().then((list) => {
      setSigs(list)
      setCurrent(list[0]?.id ?? '')
    })
    void window.facet.mail.settings().then(setSettings)
  }, [])

  const sig = sigs?.find((s) => s.id === current)

  // The editor is uncontrolled while typing; it's filled when another signature is picked.
  useEffect(() => {
    if (editor.current) editor.current.innerHTML = sig ? cleanSignature(sig.html) : ''
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, sigs === null])

  /** Copies what's in the editor into the list. */
  const takeEditor = (list: Signature[]): Signature[] => {
    const el = editor.current
    if (!el || !current) return list
    return list.map((s) => (s.id === current ? { ...s, html: cleanSignature(el.innerHTML), text: el.innerText.replace(/\n{3,}/g, '\n\n').trim() } : s))
  }

  const pick = (id: string): void => {
    setSigs((l) => (l ? takeEditor(l) : l))
    setCurrent(id)
  }

  const add = (): void => {
    const s: Signature = { id: newId(), name: `Signature ${(sigs?.length ?? 0) + 1}`, html: '', text: '' }
    setSigs((l) => [...(l ? takeEditor(l) : []), s])
    setCurrent(s.id)
    setTimeout(() => document.querySelector<HTMLInputElement>('.sig-name')?.select(), 0)
  }

  const remove = (id: string): void => {
    const rest = (sigs ?? []).filter((s) => s.id !== id)
    setSigs(rest)
    setCurrent(rest[0]?.id ?? '')
    setDefaults((d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, { signatureNew: v.signatureNew === id ? '' : v.signatureNew, signatureReply: v.signatureReply === id ? '' : v.signatureReply }])))
  }

  const format = (cmd: string, value?: string): void => {
    editor.current?.focus()
    document.execCommand(cmd, false, value)
  }

  const addImage = (file: File | undefined): void => {
    if (!file) return
    if (file.size > MAX_IMAGE) return setError(`That picture is ${Math.round(file.size / 1024)} KB. Use one under 200 KB: it's sent with every message.`)
    setError('')
    const r = new FileReader()
    r.onload = () => format('insertImage', String(r.result))
    r.readAsDataURL(file)
  }

  const save = async (): Promise<void> => {
    if (!sigs || !settings) return
    const list = takeEditor(sigs)
    await window.facet.mail.saveSignatures(list)
    let accs = accounts
    for (const a of accounts) {
      const d = defaults[a.id]
      if (d && (d.signatureNew !== (a.signatureNew ?? '') || d.signatureReply !== (a.signatureReply ?? ''))) accs = await window.facet.mail.updateAccount({ id: a.id, ...d })
    }
    // Saving signatures can clear defaults of deleted ones: read accounts back.
    onAccounts(accs === accounts ? await window.facet.mail.accounts() : accs)
    await window.facet.mail.saveSettings(settings)
    onClose()
  }

  if (!sigs || !settings) return null
  const sigOptions = [{ value: '', label: 'None' }, ...sigs.map((s) => ({ value: s.id, label: s.name }))]

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="modal mail-settings"
        role="dialog"
        aria-label="Mail settings"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && !(e.target as HTMLElement).closest('.select, .select-list') && onClose()}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <h3>
          <Settings2 size={16} /> Mail settings
        </h3>

        <h4>
          <SignatureIcon size={15} /> Signatures
        </h4>
        <div className="sig-layout">
          <div className="sig-list" role="listbox" aria-label="Signatures">
            {sigs.map((s) => (
              <button type="button" key={s.id} role="option" aria-selected={s.id === current} className={`sig-item${s.id === current ? ' on' : ''}`} onClick={() => pick(s.id)}>
                {s.name}
              </button>
            ))}
            <button type="button" className="sig-item add" onClick={add}>
              <Plus size={13} /> New signature
            </button>
          </div>
          {sig ? (
            <div className="sig-edit">
              <div className="sig-edit-top">
                <input className="text-input sig-name" value={sig.name} onChange={(e) => setSigs(sigs.map((s) => (s.id === sig.id ? { ...s, name: e.target.value } : s)))} aria-label="Signature name" maxLength={80} />
                <button type="button" className="icon-btn" onClick={() => remove(sig.id)} title="Delete this signature" aria-label="Delete this signature">
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="sig-toolbar" role="toolbar" aria-label="Formatting">
                <button type="button" className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => format('bold')} title="Bold (Ctrl+B)" aria-label="Bold">
                  <Bold size={14} />
                </button>
                <button type="button" className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => format('italic')} title="Italic (Ctrl+I)" aria-label="Italic">
                  <Italic size={14} />
                </button>
                <button type="button" className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => format('underline')} title="Underline (Ctrl+U)" aria-label="Underline">
                  <Underline size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    // Keep the selected words: the link field takes the focus.
                    const s = window.getSelection()
                    saved.current = s && s.rangeCount && editor.current?.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null
                    setLink('https://')
                  }}
                  title="Link"
                  aria-label="Link"
                >
                  <Link2 size={14} />
                </button>
                <button type="button" className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => imageInput.current?.click()} title="Add a logo or picture" aria-label="Add a picture">
                  <ImageIcon size={14} />
                </button>
                <button type="button" className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => format('removeFormat')} title="Clear formatting" aria-label="Clear formatting">
                  <RemoveFormatting size={14} />
                </button>
                <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => (addImage(e.target.files?.[0]), (e.target.value = ''))} />
              </div>
              {link !== null && (
                <div className="sig-link">
                  <input
                    className="text-input"
                    autoFocus
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    aria-label="Link address"
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') (e.stopPropagation(), setLink(null))
                      if (e.key !== 'Enter') return
                      e.preventDefault()
                      const url = link.trim()
                      setLink(null)
                      if (!/^(https?:\/\/.+|mailto:.+|tel:.+)$/i.test(url)) return
                      editor.current?.focus()
                      const s = window.getSelection()
                      if (saved.current && s) (s.removeAllRanges(), s.addRange(saved.current))
                      // With nothing selected, the address itself becomes the link's text.
                      if (!s || s.isCollapsed) document.execCommand('insertHTML', false, `<a href="${url.replace(/"/g, '&quot;')}">${url.replace(/[&<>]/g, '')}</a>`)
                      else format('createLink', url)
                    }}
                  />
                  <span className="dim">Enter to add, Esc to cancel</span>
                </div>
              )}
              <div
                ref={editor}
                className="sig-editor"
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline
                aria-label="Signature"
                onPaste={(e) => {
                  // Pasted HTML (from Word or a web page) is cleaned before it goes in.
                  const html = e.clipboardData.getData('text/html')
                  if (!html) return
                  e.preventDefault()
                  document.execCommand('insertHTML', false, cleanSignature(html))
                }}
              />
              {error && <p className="field-error">{error}</p>}
            </div>
          ) : (
            <div className="sig-edit empty">
              <p>Make a signature to add your name, role and logo to the end of your mail.</p>
              <button type="button" className="btn" onClick={add}>
                <Plus size={14} /> New signature
              </button>
            </div>
          )}
        </div>

        {accounts.length > 0 && sigs.length > 0 && (
          <>
            <h4>Defaults</h4>
            <div className="sig-defaults">
              <span />
              <span className="dim">New mail</span>
              <span className="dim">Replies and forwards</span>
              {accounts.map((a) => (
                <div key={a.id} className="sig-default-row">
                  <span className="sig-default-name" title={a.email}>
                    {a.email}
                  </span>
                  <Select
                    aria-label={`Signature for new mail from ${a.email}`}
                    value={defaults[a.id]?.signatureNew ?? ''}
                    onChange={(v) => setDefaults({ ...defaults, [a.id]: { ...defaults[a.id], signatureNew: v } })}
                    options={sigOptions}
                  />
                  <Select
                    aria-label={`Signature for replies from ${a.email}`}
                    value={defaults[a.id]?.signatureReply ?? ''}
                    onChange={(v) => setDefaults({ ...defaults, [a.id]: { ...defaults[a.id], signatureReply: v } })}
                    options={sigOptions}
                  />
                </div>
              ))}
            </div>
          </>
        )}

        <h4>Offline</h4>
        <div className="mail-offline-row">
          <span>Keep on this PC</span>
          <Select aria-label="Mail kept for offline" value={String(settings.offlineDays)} onChange={(v) => setSettings({ offlineDays: Number(v) })} options={OFFLINE_CHOICES} />
        </div>
        <p className="setting-hint">
          The Inbox's messages from this period are saved so you can read them with no connection. Mail you send while offline waits in the Outbox and goes out when you're back.
        </p>

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onSignIn}>
            <KeyRound size={14} /> Microsoft and Google sign-in…
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </div>
      </form>
    </div>
  )
}
