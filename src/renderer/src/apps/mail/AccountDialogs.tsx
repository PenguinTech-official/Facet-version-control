import { useEffect, useState } from 'react'
import { ArrowLeft, ExternalLink, KeyRound, Loader2, Mail, Server, Settings2 } from 'lucide-react'
import { PROVIDERS, providerOf, type Account, type AccountInput, type OAuthSettings, type Provider, type ServerConfig } from '@shared/mail'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { Select } from '../../components/Select'

type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** How an account signs in, as offered on the first page of "Add account". */
type Choice = 'microsoft' | 'google' | 'gmail' | 'yahoo' | 'icloud' | 'custom'

const CHOICES: { id: Choice; label: string; hint: string }[] = [
  { id: 'microsoft', label: 'Microsoft', hint: 'Outlook, Hotmail, Microsoft 365: sign in with Microsoft' },
  { id: 'google', label: 'Google', hint: 'Gmail: sign in with Google' },
  { id: 'gmail', label: 'Gmail with app password', hint: 'If Google sign-in isn\'t set up' },
  { id: 'yahoo', label: 'Yahoo', hint: 'With an app password' },
  { id: 'icloud', label: 'iCloud', hint: 'With an app-specific password' },
  { id: 'custom', label: 'Other mail server', hint: 'Your own server or webmail host (IMAP and SMTP)' }
]

const SECURITY: { value: string; label: string }[] = [
  { value: 'tls', label: 'SSL/TLS' },
  { value: 'starttls', label: 'STARTTLS' }
]

/** Common server names for a domain, to start from: mail.example.com. */
const guess = (email: string, kind: 'imap' | 'smtp'): ServerConfig => {
  const domain = email.split('@')[1] ?? ''
  return kind === 'imap' ? { host: domain ? `mail.${domain}` : '', port: 993, secure: true } : { host: domain ? `mail.${domain}` : '', port: 465, secure: true }
}

export function AccountDialog({ first, onCancel, onAdded, onOAuthSettings }: { first: boolean; onCancel(): void; onAdded(list: Account[]): void; onOAuthSettings(): void }) {
  const [choice, setChoice] = useState<Choice | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState<OAuthSettings | null>(null)
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [user, setUser] = useState('')
  const [imap, setImap] = useState<ServerConfig>({ host: '', port: 993, secure: true })
  const [smtp, setSmtp] = useState<ServerConfig>({ host: '', port: 465, secure: true })
  const [serversTouched, setServersTouched] = useState(false)

  useEffect(() => {
    void window.facet.mail.oauthSettings().then(setSettings)
  }, [choice])

  // Known providers fill in their servers; others start from mail.<domain>.
  const provider: Provider = choice === 'custom' ? 'custom' : choice === 'gmail' ? 'gmail' : choice === 'yahoo' ? 'yahoo' : choice === 'icloud' ? 'icloud' : providerOf(email)
  useEffect(() => {
    if (serversTouched) return
    if (provider !== 'custom') {
      setImap(PROVIDERS[provider].imap)
      setSmtp(PROVIDERS[provider].smtp)
    } else {
      setImap(guess(email, 'imap'))
      setSmtp(guess(email, 'smtp'))
    }
  }, [provider, email, serversTouched])

  const oauth = async (kind: 'microsoft' | 'google'): Promise<void> => {
    setBusy(true)
    setError('')
    const r = (await window.facet.mail.signIn(kind)) as Result<Account[]>
    setBusy(false)
    if (r.ok) onAdded(r.value)
    else setError(r.error)
  }

  const add = async (): Promise<void> => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setError('Type the e-mail address.')
    if (!password) return setError('Type the password.')
    setBusy(true)
    setError('')
    const input: AccountInput = { name: email.trim(), email: email.trim(), displayName: displayName.trim(), provider, auth: 'password', user: user.trim() || email.trim(), imap, smtp, password }
    const r = (await window.facet.mail.addAccount(input)) as Result<Account[]>
    setBusy(false)
    if (r.ok) onAdded(r.value)
    else setError(r.error)
  }

  const server = (label: string, v: ServerConfig, setV: (s: ServerConfig) => void, kind: 'imap' | 'smtp') => (
    <div className="mail-server">
      <span className="mail-server-label">{label}</span>
      <input className="text-input" value={v.host} onChange={(e) => (setServersTouched(true), setV({ ...v, host: e.target.value }))} placeholder={kind === 'imap' ? 'imap.example.com' : 'smtp.example.com'} spellCheck={false} aria-label={`${label} server`} />
      <input className="text-input mail-port" type="number" value={v.port} onChange={(e) => (setServersTouched(true), setV({ ...v, port: Number(e.target.value) || 0 }))} aria-label={`${label} port`} />
      <Select
        aria-label={`${label} security`}
        value={v.secure ? 'tls' : 'starttls'}
        onChange={(s) => {
          setServersTouched(true)
          // The usual ports go with the security setting.
          const secure = s === 'tls'
          const port = kind === 'imap' ? (secure ? 993 : 143) : secure ? 465 : 587
          setV({ ...v, secure, port })
        }}
        options={SECURITY}
      />
    </div>
  )

  const oauthChoice = choice === 'microsoft' || choice === 'google'
  const idMissing = choice === 'microsoft' ? !settings?.microsoftClientId : choice === 'google' ? !settings?.googleClientId : false

  return (
    <div className="modal-backdrop" onMouseDown={first ? undefined : onCancel}>
      <div className="modal mail-account" role="dialog" aria-label="Add an e-mail account" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && !first && onCancel()}>
        <h3>
          {choice && (
            <button className="icon-btn" onClick={() => (setChoice(null), setError(''))} aria-label="Back">
              <ArrowLeft size={16} />
            </button>
          )}
          <AppIcon app="mail" size={18} /> {first ? `Welcome to ${APPS.mail.short}` : 'Add an account'}
        </h3>

        {!choice && (
          <>
            <p className="setting-hint">Pick your e-mail provider.</p>
            <div className="mail-choices">
              {CHOICES.map((c) => (
                <button key={c.id} className="mail-choice" onClick={() => setChoice(c.id)}>
                  {c.id === 'custom' ? <Server size={18} /> : c.id === 'microsoft' || c.id === 'google' ? <KeyRound size={18} /> : <Mail size={18} />}
                  <span>
                    <strong>{c.label}</strong>
                    <small>{c.hint}</small>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {oauthChoice && (
          <div className="mail-oauth">
            {idMissing ? (
              <>
                <p>
                  Signing in with {choice === 'microsoft' ? 'Microsoft' : 'Google'} needs an app ID that you register (free) with {choice === 'microsoft' ? 'Microsoft Entra' : 'Google Cloud'}. Add it in the sign-in settings,
                  then come back here.
                </p>
                <button className="btn primary" onClick={onOAuthSettings}>
                  <Settings2 size={14} /> Sign-in settings
                </button>
              </>
            ) : (
              <>
                <p>Your browser opens {choice === 'microsoft' ? "Microsoft's" : "Google's"} sign-in. {APPS.mail.short} never sees your password: it gets permission to read and send mail only.</p>
                <button className="btn primary" onClick={() => oauth(choice)} disabled={busy}>
                  {busy ? <Loader2 size={14} className="spin" /> : <ExternalLink size={14} />} {busy ? 'Waiting for the browser…' : `Sign in with ${choice === 'microsoft' ? 'Microsoft' : 'Google'}`}
                </button>
              </>
            )}
          </div>
        )}

        {choice && !oauthChoice && (
          <form
            className="mail-account-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) void add()
            }}
          >
            {provider !== 'custom' && <p className="setting-hint">{PROVIDERS[provider].help}</p>}
            <label className="field">
              <span>E-mail address</span>
              <input autoFocus className="text-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" spellCheck={false} />
            </label>
            <div className="field-pair">
              <label className="field">
                <span>Password</span>
                <input className="text-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              </label>
              <label className="field">
                <span>Your name (shown to people)</span>
                <input className="text-input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Alex Doe" autoComplete="name" />
              </label>
            </div>
            {choice === 'custom' && (
              <>
                <label className="field">
                  <span>User name for the servers (if it isn't the address)</span>
                  <input className="text-input" value={user} onChange={(e) => setUser(e.target.value)} placeholder={email || 'you@example.com'} spellCheck={false} />
                </label>
                {server('Incoming (IMAP)', imap, setImap, 'imap')}
                {server('Outgoing (SMTP)', smtp, setSmtp, 'smtp')}
              </>
            )}
            <p className="setting-hint">The password is kept encrypted by Windows, for your Windows account only.</p>
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              {!first && (
                <button type="button" className="btn" onClick={onCancel}>
                  Cancel
                </button>
              )}
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? <Loader2 size={14} className="spin" /> : null} {busy ? 'Checking…' : 'Add account'}
              </button>
            </div>
          </form>
        )}
        {oauthChoice && error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

/** The app IDs for "Sign in with Microsoft / Google", with how to get them. */
export function OAuthDialog({ onClose }: { onClose(): void }) {
  const [s, setS] = useState<OAuthSettings | null>(null)
  useEffect(() => {
    void window.facet.mail.oauthSettings().then(setS)
  }, [])
  if (!s) return null
  const save = async (): Promise<void> => {
    await window.facet.mail.setOauthSettings(s)
    onClose()
  }
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="modal mail-oauth-settings"
        role="dialog"
        aria-label="Sign-in settings"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <h3>
          <Settings2 size={16} /> Sign-in settings
        </h3>
        <h4>Microsoft (Outlook, Hotmail, Microsoft 365)</h4>
        <ol className="mail-steps">
          <li>
            In the Microsoft Entra admin center, open App registrations › New registration. Pick "Accounts in any organizational directory and personal Microsoft accounts".
          </li>
          <li>Under Redirect URI choose "Public client/native (mobile and desktop)" and enter http://localhost</li>
          <li>Under API permissions › Add › APIs my organization uses › Office 365 Exchange Online, add the delegated permissions IMAP.AccessAsUser.All and SMTP.Send.</li>
          <li>Copy the Application (client) ID here.</li>
        </ol>
        <div className="field-pair">
          <label className="field">
            <span>Application (client) ID</span>
            <input className="text-input" value={s.microsoftClientId} onChange={(e) => setS({ ...s, microsoftClientId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" spellCheck={false} />
          </label>
          <label className="field">
            <span>Tenant</span>
            <input className="text-input" value={s.microsoftTenant} onChange={(e) => setS({ ...s, microsoftTenant: e.target.value })} placeholder="common" spellCheck={false} />
          </label>
        </div>
        <p className="setting-hint">"common" works for work and personal accounts. Use your tenant ID to allow only your organization.</p>
        <h4>Google (Gmail)</h4>
        <ol className="mail-steps">
          <li>In Google Cloud console, make a project, turn on the Gmail API, and set up the OAuth consent screen (add yourself as a test user).</li>
          <li>Under Credentials › Create credentials › OAuth client ID, pick "Desktop app".</li>
          <li>Copy the client ID and client secret here.</li>
        </ol>
        <div className="field-pair">
          <label className="field">
            <span>Client ID</span>
            <input className="text-input" value={s.googleClientId} onChange={(e) => setS({ ...s, googleClientId: e.target.value })} placeholder="….apps.googleusercontent.com" spellCheck={false} />
          </label>
          <label className="field">
            <span>Client secret</span>
            <input className="text-input" value={s.googleClientSecret} onChange={(e) => setS({ ...s, googleClientSecret: e.target.value })} spellCheck={false} />
          </label>
        </div>
        <div className="modal-actions">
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
