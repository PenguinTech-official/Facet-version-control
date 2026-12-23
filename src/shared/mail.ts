/** Elaris, the email client: accounts, folders and messages (shared by the main process and the UI). */

export type Provider = 'gmail' | 'outlook' | 'yahoo' | 'icloud' | 'custom'

export interface ServerConfig {
  host: string
  port: number
  /** true: TLS from the start (993, 465). false: STARTTLS (143, 587). */
  secure: boolean
}

export interface Account {
  id: string
  /** "Work", or the address. */
  name: string
  email: string
  /** Shown as the sender's name. */
  displayName: string
  provider: Provider
  /** password: a password or app password. oauth: Microsoft or Google sign-in. */
  auth: 'password' | 'oauth'
  /** The sign-in name for the servers (usually the address). */
  user: string
  imap: ServerConfig
  smtp: ServerConfig
  /** Signature ids for new mail and for replies and forwards ('' or missing: none). */
  signatureNew?: string
  signatureReply?: string
}

/** A named signature; html is cleaned (DOMPurify) when saved, text is its plain-text twin. */
export interface Signature {
  id: string
  name: string
  html: string
  text: string
}

/** Mail settings beyond accounts. */
export interface MailSettings {
  /** Keep mail from this many days on the PC for reading offline (0: only what was opened). */
  offlineDays: number
}

/** A message waiting in the Outbox (sent while offline). */
export interface OutboxItem {
  id: string
  accountId: string
  to: string
  subject: string
  queued: number
  /** Why the last try failed (offline, or a server error). */
  error?: string
}

/** An account went offline or came back. */
export interface MailStatus {
  accountId: string
  offline: boolean
}

/** What the add-account form sends. The password never comes back to the UI. */
export interface AccountInput extends Omit<Account, 'id'> {
  password?: string
}

export interface Folder {
  path: string
  name: string
  /** \Inbox, \Sent, \Drafts, \Trash, \Junk, \Archive, \All, \Flagged */
  special?: string
  unread: number
  total: number
  /** Folders inside folders: "Work/Projects" has depth 1. */
  depth: number
}

export interface Address {
  name: string
  address: string
}

export interface MessageSummary {
  uid: number
  from: Address
  to: Address[]
  subject: string
  date: number
  seen: boolean
  flagged: boolean
  attachments: boolean
}

export interface Attachment {
  index: number
  filename: string
  size: number
  contentType: string
}

export interface MessageFull extends MessageSummary {
  cc: Address[]
  replyTo: Address[]
  /** As sent; the UI cleans it (DOMPurify) and shows it in a sandboxed frame. */
  html: string
  text: string
  messageId: string
  references: string[]
  attachmentList: Attachment[]
}

export interface ListPage {
  messages: MessageSummary[]
  total: number
  /** More older messages can be loaded. */
  more: boolean
}

export interface Draft {
  accountId: string
  to: string
  cc: string
  bcc: string
  subject: string
  text: string
  /** The quoted or forwarded message, kept under the signature. */
  quote?: string
  /** The signature to add ('' or missing: none). */
  signatureId?: string
  attachments: string[]
  inReplyTo?: string
  references?: string[]
}

/** App IDs for signing in with Microsoft and Google (registered by the user: see Elaris' settings). */
export interface OAuthSettings {
  microsoftClientId: string
  /** "common" (personal and work accounts), "organizations", "consumers" or a tenant ID. */
  microsoftTenant: string
  googleClientId: string
  /** Google gives desktop apps a "secret" too; it isn't secret, but its sign-in needs it. */
  googleClientSecret: string
}

export const MAIL_IPC = {
  accounts: 'mail:accounts',
  test: 'mail:test',
  addAccount: 'mail:add-account',
  removeAccount: 'mail:remove-account',
  oauth: 'mail:oauth',
  oauthSettings: 'mail:oauth-settings',
  setOauthSettings: 'mail:set-oauth-settings',
  folders: 'mail:folders',
  list: 'mail:list',
  search: 'mail:search',
  message: 'mail:message',
  flag: 'mail:flag',
  move: 'mail:move',
  remove: 'mail:remove',
  send: 'mail:send',
  saveAttachment: 'mail:save-attachment',
  openAttachment: 'mail:open-attachment',
  updateAccount: 'mail:update-account',
  signatures: 'mail:signatures',
  saveSignatures: 'mail:save-signatures',
  settings: 'mail:settings',
  saveSettings: 'mail:save-settings',
  outbox: 'mail:outbox',
  outboxSend: 'mail:outbox-send',
  outboxRemove: 'mail:outbox-remove',
  /** The Outbox changed: OutboxItem[]. */
  outboxChanged: 'mail:outbox-changed',
  /** An account went offline or came back: MailStatus. */
  status: 'mail:status',
  /** The renderer saw the network come back. */
  online: 'mail:online',
  /** New mail or other changes in a folder: { accountId, folder }. */
  changed: 'mail:changed'
} as const

/** Server settings for the providers Elaris knows. */
export const PROVIDERS: Record<Exclude<Provider, 'custom'>, { name: string; imap: ServerConfig; smtp: ServerConfig; domains: string[]; oauth?: 'microsoft' | 'google'; help: string }> = {
  gmail: {
    name: 'Gmail',
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
    domains: ['gmail.com', 'googlemail.com'],
    oauth: 'google',
    help: 'Use an app password: Google Account › Security › 2-Step Verification › App passwords.'
  },
  outlook: {
    name: 'Outlook',
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    smtp: { host: 'smtp.office365.com', port: 587, secure: false },
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    oauth: 'microsoft',
    help: 'Outlook and Microsoft 365 accounts sign in with Microsoft.'
  },
  yahoo: {
    name: 'Yahoo',
    imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
    domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'],
    help: 'Use an app password: Yahoo Account security › Generate app password.'
  },
  icloud: {
    name: 'iCloud',
    imap: { host: 'imap.mail.me.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.me.com', port: 587, secure: false },
    domains: ['icloud.com', 'me.com', 'mac.com'],
    help: 'Use an app-specific password: appleid.apple.com › Sign-In and Security.'
  }
}

export function providerOf(email: string): Provider {
  const domain = email.split('@')[1]?.toLowerCase() ?? ''
  for (const [id, p] of Object.entries(PROVIDERS)) if (p.domains.includes(domain)) return id as Provider
  return 'custom'
}

/** "Doe, John" <john@example.com>: names with commas and such are quoted, so they stay one address. */
export function formatAddress(a: { name: string; address: string }): string {
  if (!a.name) return a.address
  const name = a.name.replace(/[\r\n]+/g, ' ')
  return `${/[,;:<>()@"\\\[\]]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name} <${a.address}>`
}

/**
 * The addresses typed in a To, Cc or Bcc field, separated by commas or semicolons (not those inside quotes or <>).
 * "Doe, John <john@example.com>" without quotes is understood too. bad: what isn't an address.
 */
export function parseAddresses(text: string): { list: { name: string; address: string }[]; bad: string[] } {
  const parts: string[] = []
  let cur = ''
  let quoted = false
  let angle = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted && c === '\\') {
      cur += c + (text[++i] ?? '')
      continue
    }
    if (c === '"') quoted = !quoted
    else if (!quoted && c === '<') angle = true
    else if (!quoted && c === '>') angle = false
    if ((c === ',' || c === ';' || c === '\n') && !quoted && !angle) {
      parts.push(cur.trim())
      cur = ''
    } else cur += c
  }
  parts.push(cur.trim())
  const list: { name: string; address: string }[] = []
  const bad: string[] = []
  let waiting = '' // "Doe" of "Doe, John <…>"
  for (const p of parts.filter(Boolean)) {
    const m = /^(.*?)\s*<\s*([^<>\s]+)\s*>$/.exec(p)
    const address = m ? m[2] : p
    if (!/^[^\s@<>",;]+@[^\s@<>",;]+$/.test(address)) {
      if (waiting) bad.push(waiting)
      waiting = p
      continue
    }
    let name = m ? m[1].trim() : ''
    if (/^".*"$/.test(name)) name = name.slice(1, -1).replace(/\\(.)/g, '$1')
    if (waiting && name) name = `${waiting}, ${name}`
    else if (waiting) bad.push(waiting)
    waiting = ''
    list.push({ name, address })
  }
  if (waiting) bad.push(waiting)
  return { list, bad }
}

/** Programs, scripts, shortcuts, disk images, macro documents and web pages: opening one can do harm. */
const RISKY = new Set(
  ('exe com scr pif bat cmd ps1 psm1 psd1 vbs vbe js jse mjs wsf wsh hta msi msp mst msix msixbundle appx appxbundle appinstaller application lnk url website scf inf reg jar jnlp cpl dll sys ocx chm hlp gadget py pyw rb pl sh ' +
    'iso img vhd vhdx one onepkg docm dotm xlsm xltm xlam xll xlsb pptm potm ppam ppsm sldm slk iqy settingcontent-ms library-ms search-ms diagcab html htm xhtml shtml mht mhtml svg').split(' ')
)
export const isRiskyFile = (name: string): boolean => RISKY.has((name.split('.').pop() ?? '').trim().toLowerCase())
