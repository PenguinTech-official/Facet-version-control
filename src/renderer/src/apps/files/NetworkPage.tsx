import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, Laptop, Loader2, Plug, Plus, Server, Trash2, Unplug, FolderSymlink, type LucideIcon } from 'lucide-react'
import { formatSize } from '@shared/fs'
import { splitUnc, type NetDrive, type NetPlace, type NetworkInfo } from '@shared/network'
import { Menu, type MenuEntry } from '../../components/Menu'
import { Select } from '../../components/Select'

/**
 * Vexa's Network page, like This PC: mapped drives, computers on the network (found by Windows, visited or added)
 * and saved network locations, with "Map network drive" and "Add network location".
 */

interface Props {
  onOpen(path: string): void
  say(text: string, error?: boolean): void
  /** Mapping or disconnecting a drive changes the drives in the sidebar. */
  onDrivesChanged(): void
}

export function NetworkPage({ onOpen, say, onDrivesChanged }: Props) {
  const [info, setInfo] = useState<NetworkInfo | null>(null)
  const [mapFor, setMapFor] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null)

  const refresh = useCallback(async (search = false) => setInfo(await window.facet.network.info(search)), [])
  useEffect(() => {
    void refresh(true)
    return window.facet.network.onChanged(setInfo)
  }, [refresh])

  const disconnect = async (d: NetDrive): Promise<void> => {
    const r = await window.facet.network.disconnect(d.letter)
    if (!r.ok) return say(r.error, true)
    say(`Disconnected ${d.letter}`)
    onDrivesChanged()
    void refresh()
  }

  const forget = async (p: NetPlace): Promise<void> => {
    await window.facet.network.forget(p.path)
    void refresh()
  }

  const placeMenu = (e: React.MouseEvent, p: NetPlace): void => {
    e.preventDefault()
    e.stopPropagation()
    const share = !!splitUnc(p.path)?.share
    setMenu({
      x: e.clientX,
      y: e.clientY,
      entries: [
        { label: 'Open', icon: FolderOpen, run: () => onOpen(p.path), keys: 'Enter' },
        share ? { label: 'Map network drive…', icon: Plug, run: () => setMapFor(p.path) } : null,
        null,
        p.source === 'saved' ? { label: 'Remove from this page', icon: Trash2, run: () => forget(p) } : null
      ]
    })
  }

  const driveMenu = (e: React.MouseEvent, d: NetDrive): void => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({
      x: e.clientX,
      y: e.clientY,
      entries: [
        { label: 'Open', icon: FolderOpen, run: () => onOpen(`${d.letter}\\`), keys: 'Enter' },
        { label: `Open ${d.remote}`, icon: Server, run: () => onOpen(d.remote) },
        null,
        { label: 'Disconnect', icon: Unplug, run: () => disconnect(d), danger: true }
      ]
    })
  }

  return (
    <div className="network-page">
      <div className="network-actions">
        <button className="btn" onClick={() => setMapFor('')}>
          <Plug size={14} /> Map network drive
        </button>
        <button className="btn" onClick={() => setAdding(true)}>
          <Plus size={14} /> Add network location
        </button>
        {info?.searching && (
          <span className="network-searching" role="status">
            <Loader2 size={14} className="spin" /> Looking for computers…
          </span>
        )}
      </div>

      {info && info.drives.length > 0 && (
        <Section title="Mapped drives">
          {info.drives.map((d) => {
            const unc = splitUnc(d.remote)
            return (
              <Tile
                key={d.letter}
                icon={Server}
                name={`${unc?.share ?? d.remote} (${d.letter})`}
                sub={d.online ? d.remote : `${d.remote} · Not connected`}
                offline={!d.online}
                usage={d.total ? { free: d.free ?? 0, total: d.total } : undefined}
                onOpen={() => onOpen(`${d.letter}\\`)}
                onMenu={(e) => driveMenu(e, d)}
              />
            )
          })}
        </Section>
      )}

      <Section title="Computers">
        {info?.computers.map((p) => (
          <Tile key={p.path} icon={Laptop} name={p.name} sub={p.source === 'found' ? 'On this network' : p.path} onOpen={() => onOpen(p.path)} onMenu={(e) => placeMenu(e, p)} />
        ))}
        {info && !info.computers.length && (
          <p className="network-empty">
            {info.searching
              ? 'Windows is looking for computers on your network. This can take half a minute.'
              : "No computers found. Windows often can't list them on home networks: add one by name (like \\\\NAS) with Add network location, or type it in the address bar."}
          </p>
        )}
      </Section>

      {info && info.locations.length > 0 && (
        <Section title="Network locations">
          {info.locations.map((p) => (
            <Tile key={p.path} icon={FolderSymlink} name={p.name} sub={p.path} onOpen={() => onOpen(p.path)} onMenu={(e) => placeMenu(e, p)} />
          ))}
        </Section>
      )}

      {mapFor !== null && (
        <MapDriveDialog
          initial={mapFor}
          onCancel={() => setMapFor(null)}
          onDone={(letter) => {
            setMapFor(null)
            say(`Connected ${letter}`)
            onDrivesChanged()
            void refresh()
          }}
        />
      )}
      {adding && (
        <AddLocationDialog
          onCancel={() => setAdding(false)}
          onDone={(path) => {
            setAdding(false)
            void refresh()
            onOpen(path)
          }}
        />
      )}
      {menu && <Menu entries={menu.entries} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="network-section" aria-label={title}>
      <h3>{title}</h3>
      <div className="drives">{children}</div>
    </section>
  )
}

function Tile(props: {
  icon: LucideIcon
  name: string
  sub: string
  offline?: boolean
  usage?: { free: number; total: number }
  onOpen(): void
  onMenu(e: React.MouseEvent): void
}) {
  const Icon = props.icon
  return (
    <button
      className={`drive-card${props.offline ? ' offline' : ''}`}
      onDoubleClick={props.onOpen}
      onKeyDown={(e) => e.key === 'Enter' && props.onOpen()}
      onContextMenu={props.onMenu}
      title={props.sub}
    >
      <Icon size={30} />
      <span className="drive-text">
        <span className="setting-label">{props.name}</span>
        {props.usage && (
          <span className="meter">
            <span style={{ width: `${((props.usage.total - props.usage.free) / props.usage.total) * 100}%` }} className={props.usage.free / props.usage.total < 0.1 ? 'low' : ''} />
          </span>
        )}
        <span className="setting-hint">{props.usage ? `${formatSize(props.usage.free)} free of ${formatSize(props.usage.total)}` : props.sub}</span>
      </span>
    </button>
  )
}

/** Turns "nas/media", "//nas/media" or "\\nas\media\" into "\\nas\media". */
function cleanUnc(v: string): string {
  const t = v.trim().replace(/\//g, '\\').replace(/\\+$/, '')
  return t.startsWith('\\\\') ? t : `\\\\${t.replace(/^\\+/, '')}`
}

function MapDriveDialog({ initial, onCancel, onDone }: { initial: string; onCancel(): void; onDone(letter: string): void }) {
  const [letters, setLetters] = useState<string[]>([])
  const [letter, setLetter] = useState('')
  const [folder, setFolder] = useState(initial)
  const [persistent, setPersistent] = useState(true)
  const [other, setOther] = useState(false)
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const folderRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void window.facet.network.freeLetters().then((l) => {
      setLetters(l)
      setLetter(l[0] ?? '')
    })
    folderRef.current?.focus()
  }, [])

  const submit = async (): Promise<void> => {
    const unc = splitUnc(cleanUnc(folder))
    if (!unc?.share) {
      setError('Type a shared folder like \\\\computer\\folder.')
      return folderRef.current?.focus()
    }
    if (other && !user.trim()) return setError('Type the user name for that computer.')
    setBusy(true)
    setError('')
    const r = await window.facet.network.map(letter, cleanUnc(folder), { persistent, user: other ? user.trim() : undefined, password: other ? password : undefined })
    setBusy(false)
    if (r.ok) onDone(letter)
    else setError(r.error)
  }

  return (
    <Dialog title="Map network drive" icon={Plug} busy={busy} submitLabel="Connect" onCancel={onCancel} onSubmit={submit}>
      <p className="setting-hint">Shows a shared folder as a drive in This PC, so every program can open it.</p>
      <div className="field">
        <span>Drive</span>
        <Select aria-label="Drive letter" value={letter} onChange={setLetter} options={letters.map((l) => ({ value: l, label: l }))} />
      </div>
      <label className="field">
        <span>Folder</span>
        <input
          ref={folderRef}
          className="text-input"
          value={folder}
          onChange={(e) => (setFolder(e.target.value), setError(''))}
          placeholder="\\NAS\media"
          spellCheck={false}
          aria-label="Shared folder"
        />
      </label>
      <label className="check-row">
        <input type="checkbox" checked={persistent} onChange={(e) => setPersistent(e.target.checked)} /> Reconnect at sign-in
      </label>
      <label className="check-row">
        <input type="checkbox" checked={other} onChange={(e) => setOther(e.target.checked)} /> Use other sign-in details
      </label>
      {other && (
        <div className="field-pair">
          <label className="field">
            <span>User name</span>
            <input className="text-input" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" spellCheck={false} aria-label="User name" />
          </label>
          <label className="field">
            <span>Password</span>
            <input className="text-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-label="Password" />
          </label>
        </div>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Dialog>
  )
}

function AddLocationDialog({ onCancel, onDone }: { onCancel(): void; onDone(path: string): void }) {
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    if (!path.trim()) return setError('Type a computer or shared folder, like \\\\NAS or \\\\NAS\\media.')
    setBusy(true)
    const p = cleanUnc(path)
    // Check it's there before saving it (a computer is checked by listing its shared folders).
    const reachable = splitUnc(p)?.share ? await window.facet.fs.exists(p) : !(await window.facet.fs.list(p)).error
    if (!reachable) {
      setBusy(false)
      return setError(`Can't reach ${p}. Check the name, and that the computer is on and shares files.`)
    }
    const r = await window.facet.network.save(p)
    setBusy(false)
    if (r.ok) onDone(r.paths?.[0] ?? p)
    else setError(r.error)
  }
  return (
    <Dialog title="Add network location" icon={Plus} busy={busy} submitLabel="Add" onCancel={onCancel} onSubmit={submit}>
      <p className="setting-hint">A computer (\\NAS) or one of its shared folders (\\NAS\media). It stays on the Network page.</p>
      <label className="field">
        <span>Location</span>
        <input autoFocus className="text-input" value={path} onChange={(e) => (setPath(e.target.value), setError(''))} placeholder="\\NAS\media" spellCheck={false} aria-label="Network location" />
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Dialog>
  )
}

function Dialog(props: { title: string; icon: LucideIcon; busy: boolean; submitLabel: string; onCancel(): void; onSubmit(): void; children: React.ReactNode }) {
  const Icon = props.icon
  return (
    <div className="modal-backdrop" onMouseDown={props.onCancel}>
      <form
        className="modal network-dialog"
        role="dialog"
        aria-label={props.title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') props.onCancel()
        }}
        onSubmit={(e) => {
          e.preventDefault()
          if (!props.busy) props.onSubmit()
        }}
      >
        <h3>
          <Icon size={16} /> {props.title}
        </h3>
        {props.children}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={props.busy}>
            {props.busy ? <Loader2 size={14} className="spin" /> : null} {props.submitLabel}
          </button>
        </div>
      </form>
    </div>
  )
}
