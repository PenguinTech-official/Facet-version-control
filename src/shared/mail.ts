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
