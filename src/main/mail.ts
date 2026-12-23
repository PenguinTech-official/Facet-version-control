import { app, BrowserWindow, dialog, ipcMain, net, safeStorage, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { ImapFlow, type FetchMessageObject, type ListResponse } from 'imapflow'
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import {
  MAIL_IPC,
  PROVIDERS,
  isRiskyFile,
  parseAddresses,
  type Account,
  type AccountInput,
  type Address,
  type Draft,
  type Folder,
  type ListPage,
  type MailSettings,
  type MailStatus,
  type MessageFull,
  type MessageSummary,
  type OAuthSettings,
  type OutboxItem,
  type Signature
} from '@shared/mail'
import { JsonFile } from './jsonFile'
import * as cache from './mailCache'
import { INTERNET, putMark } from './webMark'
import { refresh, signIn, type OAuthKind } from './oauth'

/**
 * Elaris' mail: IMAP for reading (imapflow, one connection per account that idles on the open folder so new mail
 * shows up at once), SMTP for sending (nodemailer). Passwords and sign-in tokens are encrypted by Windows
 * (safeStorage, tied to this Windows user) and never go back to the UI.
 */

const PAGE_SIZE = 50
const SEARCH_LIMIT = 200

interface Secret {
  password?: string
  oauth?: { kind: OAuthKind; refreshToken: string; accessToken: string; expires: number }
}

let accounts: Account[] = []
let secrets: Record<string, string> = {}
let oauthSettings: OAuthSettings = { microsoftClientId: '', microsoftTenant: 'common', googleClientId: '', googleClientSecret: '' }

let signatures: Signature[] = []
let settings: MailSettings = { offlineDays: 30 }
/** Outbox entries; each one's message (as sent, MIME) is in outbox\<id>.eml. */
let outbox: (OutboxItem & { envelope: { from: string; to: string[] } })[] = []

const accountsFile = new JsonFile('accounts.json', () => accounts, 200)
const secretsFile = new JsonFile('secrets.json', () => secrets, 200)
const settingsFile = new JsonFile('oauth.json', () => oauthSettings, 200)
const signaturesFile = new JsonFile('signatures.json', () => signatures, 200)
const mailSettingsFile = new JsonFile('mail-settings.json', () => settings, 200)
const outboxFile = new JsonFile('outbox.json', () => outbox, 100)
const outboxDir = (): string => join(app.getPath('userData'), 'outbox')

function readSecret(id: string): Secret {
  const enc = secrets[id]
  if (!enc) return {}
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(enc, 'base64'))) as Secret
  } catch {
    return {}
  }
}

function writeSecret(id: string, s: Secret): void {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't encrypt the password right now, so it isn't saved.")
  secrets = { ...secrets, [id]: safeStorage.encryptString(JSON.stringify(s)).toString('base64') }
  secretsFile.save()
  secretsFile.flush()
}

/** The network or the server can't be reached (as opposed to the server saying no). */
function isNetError(err: unknown): boolean {
  if (!net.isOnline()) return true
  const e = err as { code?: string; message?: string }
  const codes = ['ENOTFOUND', 'EAI_AGAIN', 'EDNS', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'ESOCKET', 'ECONNECTION', 'NoConnection', 'ETIMEOUT', 'EPIPE']
  return codes.includes(e.code ?? '') || /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|ENETUNREACH|EHOSTUNREACH|Connection not available|timed? ?out/i.test(e.message ?? '')
}

const OFFLINE = "You're offline. Try again when you're back online."

/** Accounts that can't reach their server right now. */
const offline = new Set<string>()

function setOffline(id: string, off: boolean): void {
  if (offline.has(id) === off) return
  if (off) offline.add(id)
  else offline.delete(id)
  broadcast(MAIL_IPC.status, { accountId: id, offline: off } satisfies MailStatus)
  if (!off) void flushOutbox()
}

/**
 * Server work with a fallback to what's saved on this PC: when the network (or the server) can't be reached,
 * the account is marked offline and `saved` answers instead.
 */
async function orSaved<T>(id: string, work: () => Promise<T>, saved: () => Promise<T | undefined>): Promise<T> {
  // Already offline: answer from the PC at once (no wait for a timeout) and check the server in the background.
  if (offline.has(id)) {
    const v = await saved()
    if (v !== undefined) {
      probe(id)
      return v
    }
  }
  if (!net.isOnline()) {
    setOffline(id, true)
    const v = await saved()
    if (v === undefined) throw new Error("You're offline, and this isn't saved on this PC.")
    return v
  }
  try {
    const v = await work()
    setOffline(id, false)
    return v
  } catch (err) {
    if (!isNetError(err)) throw err
    clients.delete(id)
    setOffline(id, true)
    const v = await saved()
    if (v === undefined) throw new Error("Can't reach the mail server, and this isn't saved on this PC.")
    return v
  }
}

const lastProbe = new Map<string, number>()

/** Tries to reach an offline account's server (at most every 20 s); success brings it back online. */
function probe(id: string, now = false): void {
  if (!net.isOnline() || (!now && Date.now() - (lastProbe.get(id) ?? 0) < 20_000)) return
  lastProbe.set(id, Date.now())
  clients.delete(id)
  client(id)
    .then(() => setOffline(id, false))
    .catch(() => undefined)
}

/** Friendlier words for what mail servers say. */
function mailError(err: unknown): string {
  const e = err as { message?: string; responseText?: string; code?: string; authenticationFailed?: boolean; response?: string }
  const text = e.responseText || e.response || e.message || String(err)
  if (!net.isOnline()) return OFFLINE
  if (e.authenticationFailed || /auth|credential|login|535|invalid user|password/i.test(text)) {
    return 'The server turned down the sign-in. Check the address and password (Gmail, Yahoo and iCloud need an app password).'
  }
  // nodemailer reports these under its own codes (EDNS, ECONNECTION), with Node's code in the text.
  if (e.code === 'ENOTFOUND' || e.code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/.test(text)) return "Can't find that server. Check its name."
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET'].includes(e.code ?? '') || /ECONNREFUSED|ETIMEDOUT/.test(text)) {
    return "Can't connect to the server. Check the server name, port and security setting."
  }
  if (/certificate|self.signed/i.test(text)) return "The server's security certificate isn't trusted."
  if (/STARTTLS/i.test(text)) return "The server doesn't offer encryption (STARTTLS) on that port, so the password isn't sent. Try SSL/TLS."
  return text.split(/\r?\n/)[0]
}

// ---------- sign-in for the servers ----------

/** imapflow/nodemailer credentials, refreshing the OAuth token when it's close to expiring. */
async function credentials(acc: Account): Promise<{ user: string; pass?: string; accessToken?: string }> {
  const s = readSecret(acc.id)
  if (acc.auth === 'password') return { user: acc.user, pass: s.password ?? '' }
  const o = s.oauth
  if (!o) throw new Error('Sign in again: the saved sign-in is missing.')
  if (Date.now() > o.expires - 120_000) {
    const fresh = await refresh(o.kind, oauthSettings, o.refreshToken)
    writeSecret(acc.id, { oauth: { ...o, ...fresh } })
    return { user: acc.user, accessToken: fresh.accessToken }
  }
  return { user: acc.user, accessToken: o.accessToken }
}

// ---------- IMAP connections ----------

const clients = new Map<string, Promise<ImapFlow>>()
const folderCache = new Map<string, Folder[]>()

function broadcast(channel: string, data: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, data)
}

async function openClient(acc: Account): Promise<ImapFlow> {
  const auth = await credentials(acc)
  // STARTTLS is required, never skipped: a password must not cross the network unencrypted.
  const client = new ImapFlow({ host: acc.imap.host, port: acc.imap.port, secure: acc.imap.secure, doSTARTTLS: acc.imap.secure ? undefined : true, auth, logger: false, connectionTimeout: 15_000, greetingTimeout: 15_000, clientInfo: { name: 'Facet Elaris', version: app.getVersion() } })
  client.on('error', () => clients.delete(acc.id))
  client.on('close', () => clients.delete(acc.id))
  // New mail (or mail removed elsewhere) in the folder the connection idles on.
  client.on('exists', (d: { path: string }) => broadcast(MAIL_IPC.changed, { accountId: acc.id, folder: d.path }))
  client.on('flags', (d: { path: string }) => broadcast(MAIL_IPC.changed, { accountId: acc.id, folder: d.path, flagsOnly: true }))
  await client.connect()
  return client
}

function client(id: string): Promise<ImapFlow> {
  const acc = accounts.find((a) => a.id === id)
  if (!acc) return Promise.reject(new Error('That account was removed.'))
  let c = clients.get(id)
  if (!c) {
    c = openClient(acc)
    clients.set(id, c)
    c.catch(() => clients.delete(id))
  }
  return c
}

/** Runs work with the folder selected (one at a time per connection). */
async function inFolder<T>(id: string, folder: string, work: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = await client(id)
  const lock = await c.getMailboxLock(folder)
  try {
    return await work(c)
  } finally {
    lock.release()
  }
}

const addr = (list: { name?: string; address?: string }[] | undefined): Address[] => (list ?? []).map((a) => ({ name: a.name ?? '', address: a.address ?? '' }))

function hasAttachments(node: FetchMessageObject['bodyStructure']): boolean {
  if (!node) return false
  if (node.disposition === 'attachment') return true
  return (node.childNodes ?? []).some(hasAttachments)
}

function summary(m: FetchMessageObject): MessageSummary {
  const e = m.envelope
  return {
    uid: m.uid,
    from: addr(e?.from)[0] ?? { name: '', address: '' },
    to: addr(e?.to),
    subject: e?.subject ?? '',
    date: new Date(e?.date ?? m.internalDate ?? 0).getTime() || 0,
    seen: m.flags?.has('\\Seen') ?? false,
    flagged: m.flags?.has('\\Flagged') ?? false,
    attachments: hasAttachments(m.bodyStructure)
  }
}

const SPECIAL_ORDER = ['\\Inbox', '\\Flagged', '\\Drafts', '\\Sent', '\\Archive', '\\All', '\\Junk', '\\Trash']

async function folders(id: string): Promise<Folder[]> {
  return orSaved(
    id,
    async () => {
      const out = await serverFolders(id)
      void cache.saveFolders(id, out)
      return out
    },
    async () => {
      const saved = await cache.loadFolders(id)
      if (saved) folderCache.set(id, saved)
      return saved
    }
  )
}

async function serverFolders(id: string): Promise<Folder[]> {
  const c = await client(id)
  const list: ListResponse[] = await c.list({ statusQuery: { messages: true, unseen: true } })
  const out = list
    .filter((f) => !f.flags.has('\\Noselect') && !f.flags.has('\\NonExistent'))
    .map((f) => ({
      path: f.path,
      name: f.path.toUpperCase() === 'INBOX' ? 'Inbox' : f.name,
      special: f.path.toUpperCase() === 'INBOX' ? '\\Inbox' : f.specialUse,
      unread: f.status?.unseen ?? 0,
      total: f.status?.messages ?? 0,
      depth: f.parent.length
    }))
    .sort((a, b) => {
      const sa = a.special ? SPECIAL_ORDER.indexOf(a.special) : 99
      const sb = b.special ? SPECIAL_ORDER.indexOf(b.special) : 99
      return sa - sb || a.path.localeCompare(b.path)
    })
  folderCache.set(id, out)
  return out
}

async function list(id: string, folder: string, loaded: number): Promise<ListPage> {
  return orSaved(
    id,
    async () => {
      const page = await inFolder(id, folder, async (c) => {
        const total = c.mailbox ? c.mailbox.exists : 0
        const end = total - loaded
        if (end < 1) return { messages: [], total, more: false }
        const start = Math.max(1, end - PAGE_SIZE + 1)
        const msgs = await c.fetchAll(`${start}:${end}`, { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true })
        return { messages: msgs.sort((a, b) => b.seq - a.seq).map(summary), total, more: start > 1 }
      })
      void cache.mergeList(id, folder, page.messages, loaded === 0)
      if (loaded === 0 && folder.toUpperCase() === 'INBOX') syncSoon(id)
      return page
    },
    async () => {
      const saved = await cache.loadList(id, folder)
      return { messages: saved.slice(loaded, loaded + PAGE_SIZE), total: saved.length, more: saved.length > loaded + PAGE_SIZE }
    }
  )
}

async function search(id: string, folder: string, q: string): Promise<ListPage> {
  return orSaved(
    id,
    () => serverSearch(id, folder, q),
    async () => {
      const words = q.toLowerCase()
      const hit = (a: Address): boolean => `${a.name} ${a.address}`.toLowerCase().includes(words)
      const found = (await cache.loadList(id, folder)).filter((m) => m.subject.toLowerCase().includes(words) || hit(m.from) || m.to.some(hit))
      return { messages: found.slice(0, SEARCH_LIMIT), total: found.length, more: false }
    }
  )
}

async function serverSearch(id: string, folder: string, q: string): Promise<ListPage> {
  return inFolder(id, folder, async (c) => {
    const uids = ((await c.search({ or: [{ subject: q }, { from: q }, { to: q }] }, { uid: true })) || []) as number[]
    const pick = uids.slice(-SEARCH_LIMIT)
    if (!pick.length) return { messages: [], total: 0, more: false }
    const msgs = await c.fetchAll(pick.join(','), { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true }, { uid: true })
    return { messages: msgs.map(summary).sort((a, b) => b.date - a.date), total: uids.length, more: false }
  })
}

/** The last opened messages, parsed (their attachments can be saved without downloading again). */
const parsedCache = new Map<string, ParsedMail>()

/**
 * Reads a message. mailparser's own HTML-to-text step is skipped: a message made for it (HTML nested thousands deep)
 * can hang it. Where plain text is wanted from an HTML message, the UI takes it from the page.
 */
const parseMail = (source: Buffer): Promise<ParsedMail> => simpleParser(source, { skipHtmlToText: true })

/** An attachment's name as a file name: no characters Windows can't use, and none that hide the real ending. */
function safeName(name: string | undefined, index: number): string {
  const clean = basename((name ?? '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[<>:"|?*\x00-\x1f]/g, '_'))
    .replace(/[. ]+$/, '')
    .trim()
  const ok = clean && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? clean : `attachment-${index + 1}${extname(clean)}`
  const ext = extname(ok).slice(0, 20)
  return ok.length > 150 ? ok.slice(0, 150 - ext.length) + ext : ok
}

/** A fetched message (with its source), parsed. */
function full(m: FetchMessageObject, parsed: ParsedMail): MessageFull {
  const list = (a: AddressObject | AddressObject[] | undefined): Address[] => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value.map((v) => ({ name: v.name ?? '', address: v.address ?? '' })))
  const refs = parsed.references
  return {
    ...summary(m),
    cc: list(parsed.cc),
    replyTo: list(parsed.replyTo),
    html: parsed.html || parsed.textAsHtml || '',
    text: parsed.text ?? '',
    messageId: parsed.messageId ?? '',
    references: Array.isArray(refs) ? refs : refs ? [refs] : [],
    attachmentList: parsed.attachments.map((a, index) => ({ index, filename: safeName(a.filename, index), size: a.size, contentType: a.contentType }))
  }
}

async function message(id: string, folder: string, uid: number): Promise<MessageFull> {
  return orSaved(
    id,
    async () => {
      const out = await inFolder(id, folder, async (c) => {
        const m = await c.fetchOne(String(uid), { uid: true, source: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })
        if (!m || !m.source) throw new Error('That message is gone.')
        const parsed = await parseMail(m.source)
        const key = `${id}|${folder}|${uid}`
        parsedCache.delete(key)
        parsedCache.set(key, parsed)
        if (parsedCache.size > 8) parsedCache.delete(parsedCache.keys().next().value as string)
        if (!m.flags?.has('\\Seen')) await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
        return { ...full(m, parsed), seen: true }
      })
      void cache.saveMessage(id, folder, out)
      void cache.patchList(id, folder, (l) => l.map((x) => (x.uid === uid ? { ...x, seen: true } : x)))
      return out
    },
    () => cache.loadMessage(id, folder, uid)
  )
}

/** Moved or deleted messages leave the folder's saved copy too. */
async function forgetSaved(id: string, folder: string, uids: number[]): Promise<void> {
  const gone = new Set(uids)
  await cache.patchList(id, folder, (l) => l.filter((m) => !gone.has(m.uid)))
  await cache.removeMessages(id, folder, uids)
}

// ---------- keeping the Inbox for offline ----------

const syncing = new Set<string>()
const syncTimers = new Map<string, NodeJS.Timeout>()

/** Fetches the Inbox's recent messages in the background, a few at a time (the UI's work goes between). */
function syncSoon(id: string): void {
  clearTimeout(syncTimers.get(id))
  syncTimers.set(
    id,
    setTimeout(() => void syncInbox(id).catch(() => undefined), 3000)
  )
}

async function syncInbox(id: string): Promise<void> {
  if (syncing.has(id) || offline.has(id)) return
  syncing.add(id)
  try {
    const days = settings.offlineDays
    await cache.prune(id, days)
    if (days <= 0) return
    const since = new Date(Date.now() - days * 86_400_000)
    const uids = await inFolder(id, 'INBOX', async (c) => ((await c.search({ since }, { uid: true })) || []) as number[])
    const have = await cache.savedUids(id, 'INBOX')
    // Newest first, at most 300 a round.
    const want = uids.filter((u) => !have.has(u)).reverse().slice(0, 300)
    for (let i = 0; i < want.length; i += 10) {
      if (!accounts.some((a) => a.id === id) || offline.has(id)) return
      const batch = want.slice(i, i + 10)
      // source fetches with BODY.PEEK: saving a message doesn't mark it read.
      const msgs = await inFolder(id, 'INBOX', (c) => c.fetchAll(batch.join(','), { uid: true, source: true, envelope: true, flags: true, bodyStructure: true, internalDate: true }, { uid: true }))
      for (const m of msgs) if (m.source) await cache.saveMessage(id, 'INBOX', full(m, await parseMail(m.source)))
      await new Promise((r) => setTimeout(r, 50))
    }
  } finally {
    syncing.delete(id)
  }
}

/** A folder of the account by its special use (Gmail's archive is All Mail). */
async function specialFolder(id: string, use: string): Promise<string | null> {
  const list = folderCache.get(id) ?? (await folders(id))
  const wanted = use === '\\Archive' ? ['\\Archive', '\\All'] : [use]
  for (const w of wanted) {
    const f = list.find((x) => x.special === w)
    if (f) return f.path
  }
  // Servers that don't mark special folders: go by name.
  const names: Record<string, RegExp> = { '\\Archive': /^archives?$/i, '\\Trash': /^(trash|deleted( items| messages)?|bin)$/i, '\\Junk': /^(junk|spam)( e-?mail)?$/i, '\\Sent': /^sent( items| messages| mail)?$/i }
  return list.find((x) => names[use]?.test(x.name))?.path ?? null
}

async function attachmentOf(id: string, folder: string, uid: number, index: number): Promise<{ name: string; content: Buffer }> {
  let parsed = parsedCache.get(`${id}|${folder}|${uid}`)
  if (!parsed) {
    await message(id, folder, uid)
    parsed = parsedCache.get(`${id}|${folder}|${uid}`)
  }
  const a = parsed?.attachments[index]
  if (!a) throw new Error('That attachment is gone.')
  return { name: safeName(a.filename, index), content: a.content }
}

// ---------- sending ----------

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const textHtml = (s: string): string => escapeHtml(s).replace(/\r?\n/g, '<br>')

/** The text and (with a signature) HTML of a draft: the message, the signature, then the quote. */
function bodies(d: Draft): { text: string; html?: string } {
  const sig = d.signatureId ? signatures.find((s) => s.id === d.signatureId) : undefined
  const quote = d.quote ?? ''
  const text = `${d.text.replace(/\s+$/, '')}${sig ? `\n\n-- \n${sig.text}` : ''}${quote}`
  if (!sig) return { text }
  const html =
    `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:14px">${textHtml(d.text.replace(/\s+$/, ''))}` +
    `<br><br><div class="elaris-signature">${sig.html}</div>` +
    (quote ? `<div style="color:#555">${textHtml(quote)}</div>` : '') +
    '</div>'
  return { text, html }
}

/** Sends a finished message and keeps a copy in Sent. */
async function deliver(acc: Account, envelope: { from: string; to: string[] }, raw: Buffer): Promise<void> {
  const auth = await credentials(acc)
  const transport = nodemailer.createTransport({
    host: acc.smtp.host,
    port: acc.smtp.port,
    secure: acc.smtp.secure,
    requireTLS: !acc.smtp.secure,
    connectionTimeout: 20_000,
    auth: auth.accessToken ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass }
  })
  await transport.sendMail({ envelope, raw })
  // Gmail and Microsoft keep a copy in Sent themselves; other servers need one put there.
  if (acc.provider !== 'gmail' && acc.provider !== 'outlook') {
    const sent = await specialFolder(acc.id, '\\Sent').catch(() => null)
    if (sent) await (await client(acc.id)).append(sent, raw, ['\\Seen']).catch(() => undefined)
  }
}

/** Sends now, or (offline) puts it in the Outbox. */
async function send(d: Draft): Promise<{ queued: boolean }> {
  const acc = accounts.find((a) => a.id === d.accountId)
  if (!acc) throw new Error('Pick an account to send from.')
  const read = (s: string): Address[] => {
    const { list, bad } = parseAddresses(s)
    if (bad.length) throw new Error(`“${bad[0].slice(0, 80)}” isn't an e-mail address.`)
    return list
  }
  const to = read(d.to)
  const cc = read(d.cc)
  const bcc = read(d.bcc)
  const everyone = [...to, ...cc, ...bcc].map((a) => a.address)
  if (!to.length && !cc.length && !bcc.length) throw new Error('Add someone to send it to.')
  const { text, html } = bodies(d)
  // A logo pasted into a signature goes along as an attachment shown in the message (cid:): many mail apps
  // block data: pictures.
  const inline: { cid: string; content: Buffer; contentType: string; filename: string }[] = []
  const htmlOut = html?.replace(/src="data:(image\/(?:png|jpe?g|gif|webp));base64,([a-z0-9+/=\s]+)"/gi, (_m, type: string, b64: string) => {
    const cid = `sig-${inline.length + 1}-${randomBytes(4).toString('hex')}@elaris`
    inline.push({ cid, content: Buffer.from(b64.replace(/\s/g, ''), 'base64'), contentType: type.toLowerCase(), filename: `signature-${inline.length + 1}.${type.split('/')[1].replace('jpeg', 'jpg')}` })
    return `src="cid:${cid}"`
  })
  const mail = {
    from: { name: acc.displayName || acc.name, address: acc.email },
    to,
    cc,
    subject: d.subject,
    text,
    html: htmlOut,
    inReplyTo: d.inReplyTo,
    references: d.references,
    attachments: [...d.attachments.map((path) => ({ path, filename: basename(path) })), ...inline]
  }
  // Bcc stays out of the headers; it's only in the envelope.
  const raw = await new MailComposer(mail).compile().build()
  const envelope = { from: acc.email, to: everyone }
  if (net.isOnline()) {
    try {
      await deliver(acc, envelope, raw)
      setOffline(acc.id, false)
      return { queued: false }
    } catch (err) {
      if (!isNetError(err)) throw err
    }
  }
  await queue(acc, envelope, raw, d.subject, everyone.join(', '))
  setOffline(acc.id, true)
  return { queued: true }
}

// ---------- the Outbox ----------

const publicOutbox = (): OutboxItem[] => outbox.map(({ envelope: _e, ...item }) => item)

function outboxChanged(): void {
  outboxFile.save()
  broadcast(MAIL_IPC.outboxChanged, publicOutbox())
}

async function queue(acc: Account, envelope: { from: string; to: string[] }, raw: Buffer, subject: string, to: string): Promise<void> {
  const id = randomBytes(6).toString('hex')
  await mkdir(outboxDir(), { recursive: true })
  await writeFile(join(outboxDir(), `${id}.eml`), raw)
  outbox = [...outbox, { id, accountId: acc.id, to, subject, queued: Date.now(), envelope }]
  outboxChanged()
}

async function dropOutbox(id: string): Promise<void> {
  outbox = outbox.filter((o) => o.id !== id)
  await rm(join(outboxDir(), `${id}.eml`), { force: true })
  outboxChanged()
}

let flushing: Promise<void> | null = null

/** Tries to send what's waiting; stops at the first sign the network is still away. */
function flushOutbox(): Promise<void> {
  if (flushing) return flushing
  flushing = (async () => {
    for (const item of [...outbox]) {
      const acc = accounts.find((a) => a.id === item.accountId)
      if (!acc) {
        await dropOutbox(item.id)
        continue
      }
      if (!net.isOnline()) return
      try {
        const raw = await readFile(join(outboxDir(), `${item.id}.eml`))
        await deliver(acc, item.envelope, raw)
        await dropOutbox(item.id)
        setOffline(acc.id, false)
      } catch (err) {
        const missing = (err as { code?: string }).code === 'ENOENT'
        if (missing) {
          await dropOutbox(item.id)
          continue
        }
        outbox = outbox.map((o) => (o.id === item.id ? { ...o, error: isNetError(err) ? 'Waiting for the network' : mailError(err) } : o))
        outboxChanged()
        if (isNetError(err)) return
      }
    }
  })().finally(() => (flushing = null))
  return flushing
}

// ---------- accounts ----------

async function test(input: AccountInput): Promise<void> {
  const auth = input.auth === 'password' ? { user: input.user, pass: input.password ?? '' } : null
  if (!auth) return
  const c = new ImapFlow({ host: input.imap.host, port: input.imap.port, secure: input.imap.secure, doSTARTTLS: input.imap.secure ? undefined : true, auth, logger: false })
  try {
    await c.connect()
  } catch (err) {
    throw new Error(`Receiving (IMAP): ${mailError(err)}`)
  } finally {
    await c.logout().catch(() => undefined)
  }
  const t = nodemailer.createTransport({ host: input.smtp.host, port: input.smtp.port, secure: input.smtp.secure, requireTLS: !input.smtp.secure, auth })
  try {
    await t.verify()
  } catch (err) {
    throw new Error(`Sending (SMTP): ${mailError(err)}`)
  }
}

function load(): void {
  const a = accountsFile.read()
  accounts = Array.isArray(a) ? (a as Account[]).filter((x) => typeof x?.id === 'string') : []
  const s = secretsFile.read()
  secrets = s && typeof s === 'object' ? (s as Record<string, string>) : {}
  const o = settingsFile.read() as Partial<OAuthSettings> | undefined
  if (o && typeof o === 'object') oauthSettings = { ...oauthSettings, ...o }
  const sig = signaturesFile.read()
  signatures = Array.isArray(sig) ? (sig as Signature[]).filter((x) => typeof x?.id === 'string' && typeof x.html === 'string') : []
  const ms = mailSettingsFile.read() as Partial<MailSettings> | undefined
  if (ms && typeof ms === 'object' && Number.isFinite(ms.offlineDays)) settings = { offlineDays: Math.max(0, Math.min(3650, Number(ms.offlineDays))) }
  const ob = outboxFile.read()
  outbox = Array.isArray(ob) ? (ob as typeof outbox).filter((x) => typeof x?.id === 'string' && Array.isArray(x.envelope?.to)) : []
}

const MAX_SIGNATURES = 30
/** Room for a small logo pasted in (as a data: URL). */
const MAX_SIGNATURE_HTML = 400_000

function cleanSignatures(v: unknown): Signature[] {
  if (!Array.isArray(v)) return signatures
  const str = (x: unknown, max: number): string => (typeof x === 'string' ? x.slice(0, max) : '')
  return v.slice(0, MAX_SIGNATURES).flatMap((s) => {
    const x = (s ?? {}) as Partial<Signature>
    const html = str(x.html, MAX_SIGNATURE_HTML)
    // The UI cleans the HTML (DOMPurify); this is a second line against anything that slipped by.
    if (/<script|<iframe|<object|<embed|\son\w+\s*=|javascript:/i.test(html)) return []
    return [{ id: str(x.id, 40) || randomBytes(6).toString('hex'), name: str(x.name, 80).trim() || 'Signature', html, text: str(x.text, 20_000) }]
  })
}

/** Copies of attachments that were opened. */
const attachmentDir = (): string => join(app.getPath('temp'), 'facet-elaris')

/** Removes opened attachments after a day (not at once: one may still be open in another program). */
async function cleanAttachments(): Promise<void> {
  for (const n of await readdir(attachmentDir()).catch(() => [] as string[])) {
    const p = join(attachmentDir(), n)
    const s = await stat(p).catch(() => null)
    if (s && Date.now() - s.mtimeMs > 86_400_000) await rm(p, { recursive: true, force: true }).catch(() => undefined)
  }
}

const fail = (err: unknown): { ok: false; error: string } => ({ ok: false, error: err instanceof Error ? err.message : mailError(err) })

export function setupMail(): void {
  load()
  setTimeout(() => void cleanAttachments(), 10_000)
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 2000
  const uidList = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n > 0).slice(0, 5000) : [])
  const wrap =
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    async (_e: Electron.IpcMainInvokeEvent, ...a: A): Promise<{ ok: true; value: R } | { ok: false; error: string }> => {
      try {
        return { ok: true, value: await fn(...a) }
      } catch (err) {
        return fail(err instanceof Error && !(err as { responseText?: string }).responseText && !(err as { code?: string }).code ? err : new Error(mailError(err)))
      }
    }

  ipcMain.handle(MAIL_IPC.accounts, () => accounts)
  ipcMain.handle(
    MAIL_IPC.test,
    wrap(async (input: AccountInput) => test(input))
  )
  ipcMain.handle(
    MAIL_IPC.addAccount,
    wrap(async (input: AccountInput) => {
      if (!isStr(input?.email) || !input.imap?.host || !input.smtp?.host) throw new Error('Fill in the address and both servers.')
      await test(input)
      const acc: Account = {
        id: randomBytes(6).toString('hex'),
        name: input.name || input.email,
        email: input.email.trim(),
        displayName: input.displayName ?? '',
        provider: input.provider,
        auth: 'password',
        user: input.user || input.email,
        imap: { host: input.imap.host.trim(), port: Number(input.imap.port), secure: !!input.imap.secure },
        smtp: { host: input.smtp.host.trim(), port: Number(input.smtp.port), secure: !!input.smtp.secure }
      }
      writeSecret(acc.id, { password: input.password ?? '' })
      accounts = [...accounts, acc]
      accountsFile.save()
      return accounts
    })
  )
  ipcMain.handle(
    MAIL_IPC.oauth,
    wrap(async (kind: OAuthKind, loginHint?: string) => {
      if (kind !== 'microsoft' && kind !== 'google') throw new Error('Unknown sign-in.')
      const t = await signIn(kind, oauthSettings, typeof loginHint === 'string' ? loginHint : undefined)
      if (!t.email) throw new Error("The sign-in didn't say which address it's for.")
      const provider = kind === 'microsoft' ? 'outlook' : 'gmail'
      const p = PROVIDERS[provider]
      const existing = accounts.find((a) => a.email.toLowerCase() === t.email.toLowerCase())
      const acc: Account = existing ?? { id: randomBytes(6).toString('hex'), name: t.email, email: t.email, displayName: '', provider, auth: 'oauth', user: t.email, imap: p.imap, smtp: p.smtp }
      writeSecret(acc.id, { oauth: { kind, refreshToken: t.refreshToken, accessToken: t.accessToken, expires: t.expires } })
      if (!existing) accounts = [...accounts, acc]
      else accounts = accounts.map((a) => (a.id === acc.id ? { ...a, auth: 'oauth' } : a))
      accountsFile.save()
      clients.delete(acc.id)
      return accounts
    })
  )
  ipcMain.handle(MAIL_IPC.removeAccount, async (_e, id: unknown) => {
    if (!isStr(id)) return accounts
    const c = clients.get(id)
    clients.delete(id)
    void c?.then((x) => x.logout()).catch(() => undefined)
    accounts = accounts.filter((a) => a.id !== id)
    const { [id]: _gone, ...rest } = secrets
    secrets = rest
    accountsFile.save()
    secretsFile.save()
    void cache.forget(id)
    for (const o of outbox.filter((x) => x.accountId === id)) void dropOutbox(o.id)
    offline.delete(id)
    return accounts
  })
  ipcMain.handle(MAIL_IPC.updateAccount, (_e, patch: unknown) => {
    const p = (patch && typeof patch === 'object' ? patch : {}) as Partial<Account>
    const str = (x: unknown, max = 200): string | undefined => (typeof x === 'string' ? x.trim().slice(0, max) : undefined)
    accounts = accounts.map((a) => {
      if (a.id !== p.id) return a
      const next = { ...a }
      const name = str(p.name)
      if (name) next.name = name
      const dn = str(p.displayName)
      if (dn !== undefined) next.displayName = dn
      const sn = str(p.signatureNew, 40)
      if (sn !== undefined) next.signatureNew = sn
      const sr = str(p.signatureReply, 40)
      if (sr !== undefined) next.signatureReply = sr
      return next
    })
    accountsFile.save()
    return accounts
  })
  ipcMain.handle(MAIL_IPC.signatures, () => signatures)
  ipcMain.handle(MAIL_IPC.saveSignatures, (_e, list: unknown) => {
    signatures = cleanSignatures(list)
    signaturesFile.save()
    // Defaults that point at a deleted signature are cleared.
    const ids = new Set(signatures.map((s) => s.id))
    accounts = accounts.map((a) => ({ ...a, signatureNew: a.signatureNew && ids.has(a.signatureNew) ? a.signatureNew : '', signatureReply: a.signatureReply && ids.has(a.signatureReply) ? a.signatureReply : '' }))
    accountsFile.save()
    return signatures
  })
  ipcMain.handle(MAIL_IPC.settings, () => settings)
  ipcMain.handle(MAIL_IPC.saveSettings, (_e, s: unknown) => {
    const days = Number((s as Partial<MailSettings> | undefined)?.offlineDays)
    if (Number.isFinite(days)) settings = { offlineDays: Math.max(0, Math.min(3650, Math.round(days))) }
    mailSettingsFile.save()
    for (const a of accounts) syncSoon(a.id)
    return settings
  })
  ipcMain.handle(MAIL_IPC.outbox, () => publicOutbox())
  ipcMain.handle(
    MAIL_IPC.outboxSend,
    wrap(async () => {
      await flushOutbox()
      if (outbox.length && !net.isOnline()) throw new Error(OFFLINE)
    })
  )
  ipcMain.handle(MAIL_IPC.outboxRemove, async (_e, id: unknown) => {
    if (typeof id === 'string') await dropOutbox(id)
    return publicOutbox()
  })
  ipcMain.on(MAIL_IPC.online, () => {
    if (outbox.length) void flushOutbox()
    for (const id of offline) probe(id, true)
  })
  // While mail waits, try again every minute; offline accounts are checked every 30 s.
  setInterval(() => outbox.length && net.isOnline() && void flushOutbox(), 60_000)
  setInterval(() => offline.forEach((id) => probe(id)), 30_000)
  if (outbox.length) setTimeout(() => void flushOutbox(), 5000)
  ipcMain.handle(MAIL_IPC.oauthSettings, () => oauthSettings)
  ipcMain.handle(MAIL_IPC.setOauthSettings, (_e, s: unknown) => {
    const v = (s && typeof s === 'object' ? s : {}) as Partial<OAuthSettings>
    const str = (x: unknown, max = 300): string => (typeof x === 'string' ? x.trim().slice(0, max) : '')
    oauthSettings = { microsoftClientId: str(v.microsoftClientId), microsoftTenant: str(v.microsoftTenant) || 'common', googleClientId: str(v.googleClientId), googleClientSecret: str(v.googleClientSecret) }
    settingsFile.save()
    return oauthSettings
  })
  ipcMain.handle(MAIL_IPC.folders, wrap(async (id: string) => folders(id)))
  ipcMain.handle(MAIL_IPC.list, wrap(async (id: string, folder: string, loaded: number) => list(id, folder, Math.max(0, Number(loaded) || 0))))
  ipcMain.handle(MAIL_IPC.search, wrap(async (id: string, folder: string, q: string) => search(id, folder, String(q).slice(0, 200))))
  ipcMain.handle(MAIL_IPC.message, wrap(async (id: string, folder: string, uid: number) => message(id, folder, Number(uid))))
  ipcMain.handle(
    MAIL_IPC.flag,
    wrap(async (id: string, folder: string, uids: unknown, flag: string, on: boolean) => {
      if (flag !== '\\Seen' && flag !== '\\Flagged') throw new Error('Unknown flag.')
      const range = uidList(uids).join(',')
      if (!range) return
      if (!net.isOnline() || offline.has(id)) throw (probe(id, true), new Error(OFFLINE))
      await inFolder(id, folder, (c) => (on ? c.messageFlagsAdd(range, [flag], { uid: true }) : c.messageFlagsRemove(range, [flag], { uid: true })))
      const set = new Set(uidList(uids))
      const field = flag === '\\Seen' ? 'seen' : 'flagged'
      void cache.patchList(id, folder, (l) => l.map((m) => (set.has(m.uid) ? { ...m, [field]: !!on } : m)))
    })
  )
  ipcMain.handle(
    MAIL_IPC.move,
    wrap(async (id: string, folder: string, uids: unknown, to: string) => {
      const range = uidList(uids).join(',')
      const dest = to.startsWith('\\') ? await specialFolder(id, to) : to
      if (!dest) throw new Error(to === '\\Archive' ? 'This account has no Archive folder.' : "Can't find that folder.")
      if (!range) return
      if (!net.isOnline() || offline.has(id)) throw (probe(id, true), new Error(OFFLINE))
      await inFolder(id, folder, (c) => c.messageMove(range, dest, { uid: true }))
      await forgetSaved(id, folder, uidList(uids))
    })
  )
  ipcMain.handle(
    MAIL_IPC.remove,
    wrap(async (id: string, folder: string, uids: unknown) => {
      const range = uidList(uids).join(',')
      if (!range) return
      if (!net.isOnline() || offline.has(id)) throw (probe(id, true), new Error(OFFLINE))
      // Into the trash first; from the trash (or with no trash), for good.
      const trash = await specialFolder(id, '\\Trash')
      await inFolder(id, folder, async (c): Promise<unknown> => (trash && trash !== folder ? c.messageMove(range, trash, { uid: true }) : c.messageDelete(range, { uid: true })))
      await forgetSaved(id, folder, uidList(uids))
    })
  )
  ipcMain.handle(
    MAIL_IPC.send,
    wrap(async (d: Draft) => {
      if (!d || typeof d !== 'object') throw new Error('Nothing to send.')
      const s = (x: unknown, max = 100_000): string => (typeof x === 'string' ? x.slice(0, max) : '')
      return send({
        accountId: s(d.accountId, 40),
        to: s(d.to, 5000),
        cc: s(d.cc, 5000),
        bcc: s(d.bcc, 5000),
        subject: s(d.subject, 1000),
        text: s(d.text, 2_000_000),
        quote: s(d.quote, 2_000_000),
        signatureId: s(d.signatureId, 40),
        attachments: Array.isArray(d.attachments) ? d.attachments.filter((p): p is string => typeof p === 'string').slice(0, 100) : [],
        inReplyTo: typeof d.inReplyTo === 'string' ? d.inReplyTo.slice(0, 1000) : undefined,
        references: Array.isArray(d.references) ? d.references.filter((r): r is string => typeof r === 'string').slice(0, 100) : undefined
      })
    })
  )
  const saveAttachment = async (a: { name: string; content: Buffer }): Promise<string> => {
    const win = BrowserWindow.getFocusedWindow()
    const opts = { defaultPath: join(app.getPath('downloads'), a.name) }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return ''
    await writeFile(r.filePath, a.content)
    await putMark(r.filePath, INTERNET)
    return r.filePath
  }
  ipcMain.handle(
    MAIL_IPC.saveAttachment,
    wrap(async (id: string, folder: string, uid: number, index: number) => saveAttachment(await attachmentOf(id, folder, Number(uid), Number(index))))
  )
  ipcMain.handle(
    MAIL_IPC.openAttachment,
    wrap(async (id: string, folder: string, uid: number, index: number) => {
      const a = await attachmentOf(id, folder, Number(uid), Number(index))
      if (isRiskyFile(a.name)) {
        const win = BrowserWindow.getFocusedWindow()
        const ask = {
          type: 'warning' as const,
          title: 'Elaris',
          message: `“${a.name}” could harm your PC.`,
          detail: "It's a kind of file that can run programs or show a fake sign-in page. Open it only if you were expecting it and trust the sender: addresses can be faked.",
          buttons: ['Cancel', 'Save…', 'Open anyway'],
          defaultId: 0,
          cancelId: 0,
          noLink: true
        }
        const { response } = win ? await dialog.showMessageBox(win, ask) : await dialog.showMessageBox(ask)
        if (response === 1) await saveAttachment(a)
        if (response !== 2) return
      }
      const dir = join(attachmentDir(), randomBytes(4).toString('hex'))
      await mkdir(dir, { recursive: true })
      const p = join(dir, a.name)
      await writeFile(p, a.content)
      await putMark(p, INTERNET)
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    })
  )
  app.on('before-quit', () => {
    for (const c of clients.values()) void c.then((x) => x.logout()).catch(() => undefined)
  })
}
