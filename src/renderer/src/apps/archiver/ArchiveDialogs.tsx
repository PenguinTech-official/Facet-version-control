import { useEffect, useMemo, useRef, useState } from 'react'
import { Eye, EyeOff, FileArchive, FolderOpen, Lock } from 'lucide-react'
import { FORMATS, LEVELS, type ArchiveFormat, type CreateOptions, type RarOptions } from '@shared/archive'
import { formatSize, type FileEntry } from '@shared/fs'
import { Select } from '../../components/Select'

/** Split sizes offered (bytes); 0 = one file. */
const SPLITS: { value: number; label: string }[] = [
  { value: 0, label: "Don't split" },
  { value: 25 * 1024 ** 2, label: '25 MB (email attachments)' },
  { value: 100 * 1024 ** 2, label: '100 MB' },
  { value: 700 * 1024 ** 2, label: '700 MB (CD)' },
  { value: 4095 * 1024 ** 2, label: '4 GB (FAT32 USB drives)' },
  { value: 4480 * 1024 ** 2, label: '4.38 GB (DVD)' },
  { value: -1, label: 'Custom…' }
]

const LAST = 'facet.zyvera.compress'
interface Last {
  format: ArchiveFormat
  level: number
}
function lastChoice(): Last {
  try {
    const v = JSON.parse(localStorage.getItem(LAST) ?? '') as Last
    if (FORMATS.some((f) => f.id === v.format) && LEVELS.some((l) => l.value === v.level)) return v
  } catch {
    /* first time */
  }
  return { format: 'zip', level: 5 }
}

const LAST_RAR = 'facet.zyvera.compress.rar'
function lastRar(): RarOptions {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_RAR) ?? '') as RarOptions
    if (v && typeof v === 'object') return { recovery: !!v.recovery, solid: !!v.solid, lock: !!v.lock, rar4: !!v.rar4 }
  } catch {
    /* first time */
  }
  return { recovery: true, solid: true, lock: false, rar4: false }
}

const RAR_CHOICES: [keyof RarOptions, string][] = [
  ['recovery', 'Add recovery record (repairs small damage)'],
  ['solid', 'Solid archive (smaller, slower to change)'],
  ['lock', "Lock archive (can't be changed later)"],
  ['rar4', 'RAR4 format (for very old programs)']
]
const folderName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p
const stemOf = (e: FileEntry): string => (e.isDir ? e.name : e.name.replace(/\.[^.]+$/, '') || e.name)

interface CompressProps {
  items: FileEntry[]
  /** The folder the items are in: the default place to save. */
  dir: string
  onCancel(): void
  onCreate(opts: CreateOptions): void
}

/** "Add to archive": format, level, password and split size for a new archive. */
export function CompressDialog({ items, dir, onCancel, onCreate }: CompressProps) {
  const last = useMemo(lastChoice, [])
  const oneFile = items.length === 1 && !items[0].isDir
  const [format, setFormat] = useState<ArchiveFormat>(last.format)
  const fmt = FORMATS.find((f) => f.id === format)!
  // GZ/XZ/BZ2 keep the file's extension (notes.txt.gz); the others drop it (notes.zip).
  const defaultName = (single: boolean): string => (items.length === 1 ? (oneFile && single ? items[0].name : stemOf(items[0])) : folderName(dir) || 'Archive')
  const [name, setName] = useState(() => defaultName(fmt.single))
  const [nameTouched, setNameTouched] = useState(false)
  useEffect(() => {
    if (!nameTouched) setName(defaultName(fmt.single))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fmt.single])
  const [saveIn, setSaveIn] = useState(dir)
  const [level, setLevel] = useState(last.level)
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [encryptNames, setEncryptNames] = useState(true)
  const [split, setSplit] = useState(0)
  const [customMb, setCustomMb] = useState(50)
  const nameRef = useRef<HTMLInputElement>(null)
  // RAR is offered only when WinRAR is installed (it makes the file).
  const [winrar, setWinrar] = useState<boolean | null>(null)
  const [rarOpts, setRarOpts] = useState<RarOptions>(lastRar)
  useEffect(() => {
    void window.facet.archive.tools().then((t) => setWinrar(t.winrar))
  }, [])
  useEffect(() => {
    if (fmt.winrar && winrar === false) setFormat('zip')
  }, [fmt.winrar, winrar])

  useEffect(() => {
    nameRef.current?.select()
  }, [])

  // Formats for one file only can't be picked for folders or several files.
  useEffect(() => {
    if (fmt.single && !oneFile) setFormat('zip')
  }, [fmt.single, oneFile])

  const size = items.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0)
  const hasFolders = items.some((e) => e.isDir)
  const volumeSize = split === -1 ? Math.max(1, customMb) * 1024 ** 2 : split
  const levelOk = fmt.levels
  const minLevel = format === 'zip' || format === '7z' || format === 'rar' ? 0 : 1

  const submit = (): void => {
    if (!name.trim()) return nameRef.current?.focus()
    localStorage.setItem(LAST, JSON.stringify({ format, level } satisfies Last))
    if (format === 'rar') localStorage.setItem(LAST_RAR, JSON.stringify(rarOpts))
    onCreate({
      name: name.trim(),
      dir: saveIn,
      format,
      level: Math.max(minLevel, level),
      password: fmt.password && password ? password : undefined,
      encryptNames: fmt.encryptNames && encryptNames,
      volumeSize: fmt.volumes && volumeSize > 0 ? volumeSize : undefined,
      rar: format === 'rar' ? rarOpts : undefined
    })
  }

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form
        className="modal compress-dialog"
        role="dialog"
        aria-label="Add to archive"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onCancel()
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <h3>
          <FileArchive size={16} /> Add to archive
        </h3>
        <p className="setting-hint">
          {items.length === 1 ? items[0].name : `${items.length} items`}
          {size > 0 && ` · ${formatSize(size)}${hasFolders ? ' + folders' : ''}`}
        </p>

        <label className="field">
          <span>Name</span>
          <span className="field-row">
            <input ref={nameRef} className="text-input grow" value={name} onChange={(e) => (setName(e.target.value), setNameTouched(true))} spellCheck={false} aria-label="Archive name" />
            <span className="field-suffix">{format === 'rar' && volumeSize > 0 ? '.part1.rar' : `.${format}${fmt.volumes && volumeSize > 0 ? '.001' : ''}`}</span>
          </span>
        </label>

        <label className="field">
          <span>Save in</span>
          <span className="field-row">
            <input className="text-input grow" value={saveIn} onChange={(e) => setSaveIn(e.target.value)} spellCheck={false} aria-label="Folder to save in" />
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const [p] = await window.facet.fs.pick({ folders: true })
                if (p) setSaveIn(p)
              }}
            >
              <FolderOpen size={14} /> Browse…
            </button>
          </span>
        </label>

        <div className="field">
          <span>Format</span>
          <div className="format-grid" role="radiogroup" aria-label="Format">
            {FORMATS.filter((f) => !f.winrar || winrar).map((f) => {
              const disabled = f.single && !oneFile
              return (
                <button
                  key={f.id}
                  type="button"
                  role="radio"
                  aria-checked={format === f.id}
                  className={`format-card${format === f.id ? ' on' : ''}`}
                  disabled={disabled}
                  title={disabled ? `${f.label} holds a single file` : f.hint}
                  onClick={() => setFormat(f.id)}
                >
                  <strong>{f.label}</strong>
                  <small>{f.hint}</small>
                </button>
              )
            })}
          </div>
        </div>

        <div className="field-pair">
          <div className="field">
            <span>Compression</span>
            <Select
              aria-label="Compression"
              value={levelOk ? Math.max(minLevel, level) : 0}
              disabled={!levelOk}
              onChange={setLevel}
              options={
                levelOk
                  ? LEVELS.filter((l) => l.value >= minLevel).map((l) => ({ value: l.value, label: l.label }))
                  : [{ value: 0, label: 'None (TAR only collects files)' }]
              }
            />
          </div>
          <div className="field">
            <span>Split into parts</span>
            <Select aria-label="Split into parts" value={fmt.volumes ? split : 0} disabled={!fmt.volumes} onChange={setSplit} options={SPLITS} />
            {fmt.volumes && split === -1 && (
              <span className="field-row">
                <input type="number" className="number-input" min={1} value={customMb} onChange={(e) => setCustomMb(Number(e.target.value) || 1)} aria-label="Part size in MB" /> MB per part
              </span>
            )}
          </div>
        </div>

        {format === 'rar' && (
          <div className="rar-options" role="group" aria-label="RAR options">
            {RAR_CHOICES.map(([key, label]) => (
              <label key={key} className="check-row">
                <input type="checkbox" checked={!!rarOpts[key]} onChange={(e) => setRarOpts((o) => ({ ...o, [key]: e.target.checked }))} /> {label}
              </label>
            ))}
          </div>
        )}

        <label className="field">
          <span>
            <Lock size={12} /> Password {!fmt.password && <em className="dim">(ZIP, 7z and RAR only)</em>}
          </span>
          <span className="field-row">
            <input
              className="text-input grow"
              type={showPw ? 'text' : 'password'}
              value={fmt.password ? password : ''}
              disabled={!fmt.password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={fmt.password ? 'None' : ''}
              autoComplete="new-password"
              aria-label="Password"
            />
            <button type="button" className="icon-btn" disabled={!fmt.password} onClick={() => setShowPw((x) => !x)} aria-label={showPw ? 'Hide password' : 'Show password'} title={showPw ? 'Hide password' : 'Show password'}>
              {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </span>
        </label>
        {fmt.password && password && (
          <p className="setting-hint">
            {format === 'zip' ? 'Encrypted with AES-256. ' : ''}
            Keep the password somewhere safe: without it, nobody (not even Zyvera) can open these files.
          </p>
        )}
        {fmt.encryptNames && password && (
          <label className="check-row">
            <input type="checkbox" checked={encryptNames} onChange={(e) => setEncryptNames(e.target.checked)} /> Hide file names too (the archive can't be listed without the password)
          </label>
        )}

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Create
          </button>
        </div>
      </form>
    </div>
  )
}

interface PasswordProps {
  /** File name of the archive. */
  name: string
  error?: string
  busy?: boolean
  onCancel(): void
  onSubmit(password: string): void
}

/** Asks for the password of a protected archive. */
export function PasswordDialog({ name, error, busy, onCancel, onSubmit }: PasswordProps) {
  const [pw, setPw] = useState('')
  const [show, setShow] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [error])
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form
        className="modal"
        role="dialog"
        aria-label="Password"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onCancel()
        }}
        onSubmit={(e) => {
          e.preventDefault()
          if (pw) onSubmit(pw)
        }}
      >
        <h3>
          <Lock size={16} /> {name} is password-protected
        </h3>
        <p className="setting-hint">Zyvera keeps the password until Facet closes. It is never saved.</p>
        <span className="field-row">
          <input ref={ref} className="text-input grow" type={show ? 'text' : 'password'} value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" aria-label="Password" aria-invalid={!!error} autoComplete="off" />
          <button type="button" className="icon-btn" onClick={() => setShow((x) => !x)} aria-label={show ? 'Hide password' : 'Show password'} title={show ? 'Hide password' : 'Show password'}>
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </span>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!pw || busy}>
            {busy ? 'Checking…' : 'Open'}
          </button>
        </div>
      </form>
    </div>
  )
}
