import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ImapFlow, type FetchMessageObject, type ListResponse } from 'imapflow'
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import {
  MAIL_IPC,
  PROVIDERS,
  type Account,
  type AccountInput,
  type Address,
  type Draft,
  type Folder,
  type ListPage,
  type MessageFull,
  type MessageSummary,
  type OAuthSettings
} from '@shared/mail'
import { JsonFile } from './jsonFile'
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

const accountsFile = new JsonFile('accounts.json', () => accounts, 200)
const secretsFile = new JsonFile('secrets.json', () => secrets, 200)
const settingsFile = new JsonFile('oauth.json', () => oauthSettings, 200)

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

/** Friendlier words for what mail servers say. */
function mailError(err: unknown): string {
  const e = err as { message?: string; responseText?: string; code?: string; authenticationFailed?: boolean; response?: string }
  const text = e.responseText || e.response || e.message || String(err)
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
  const client = new ImapFlow({ host: acc.imap.host, port: acc.imap.port, secure: acc.imap.secure, doSTARTTLS: acc.imap.secure ? undefined : true, auth, logger: false, clientInfo: { name: 'Facet Elaris', version: app.getVersion() } })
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
  return inFolder(id, folder, async (c) => {
    const total = c.mailbox ? c.mailbox.exists : 0
    const end = total - loaded
    if (end < 1) return { messages: [], total, more: false }
    const start = Math.max(1, end - PAGE_SIZE + 1)
    const msgs = await c.fetchAll(`${start}:${end}`, { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true })
    return { messages: msgs.sort((a, b) => b.seq - a.seq).map(summary), total, more: start > 1 }
  })
}

async function search(id: string, folder: string, q: string): Promise<ListPage> {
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

async function message(id: string, folder: string, uid: number): Promise<MessageFull> {
  return inFolder(id, folder, async (c) => {
    const m = await c.fetchOne(String(uid), { uid: true, source: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })
    if (!m || !m.source) throw new Error('That message is gone.')
    const parsed = await simpleParser(m.source)
    const key = `${id}|${folder}|${uid}`
    parsedCache.delete(key)
    parsedCache.set(key, parsed)
    if (parsedCache.size > 8) parsedCache.delete(parsedCache.keys().next().value as string)
    if (!m.flags?.has('\\Seen')) await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
    const list = (a: AddressObject | AddressObject[] | undefined): Address[] => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value.map((v) => ({ name: v.name ?? '', address: v.address ?? '' })))
    const refs = parsed.references
    return {
      ...summary(m),
      seen: true,
      cc: list(parsed.cc),
      replyTo: list(parsed.replyTo),
      html: parsed.html || parsed.textAsHtml || '',
      text: parsed.text ?? '',
      messageId: parsed.messageId ?? '',
      references: Array.isArray(refs) ? refs : refs ? [refs] : [],
      attachmentList: parsed.attachments.map((a, index) => ({ index, filename: a.filename || `attachment-${index + 1}`, size: a.size, contentType: a.contentType }))
    }
  })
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
  return { name: basename(a.filename || `attachment-${index + 1}`), content: a.content }
}

// ---------- sending ----------

async function send(d: Draft): Promise<void> {
  const acc = accounts.find((a) => a.id === d.accountId)
  if (!acc) throw new Error('Pick an account to send from.')
  const split = (s: string): string[] => s.split(/[,;]/).map((x) => x.trim()).filter(Boolean)
  const to = split(d.to)
  const cc = split(d.cc)
  const bcc = split(d.bcc)
  if (!to.length && !cc.length && !bcc.length) throw new Error('Add someone to send it to.')
  const auth = await credentials(acc)
  const transport = nodemailer.createTransport({
    host: acc.smtp.host,
    port: acc.smtp.port,
    secure: acc.smtp.secure,
    requireTLS: !acc.smtp.secure,
    auth: auth.accessToken ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass }
  })
  const mail = {
    from: { name: acc.displayName || acc.name, address: acc.email },
    to,
    cc,
    bcc,
    subject: d.subject,
    text: d.text,
    inReplyTo: d.inReplyTo,
    references: d.references,
    attachments: d.attachments.map((path) => ({ path, filename: basename(path) }))
  }
  const raw = await new MailComposer({ ...mail, bcc: undefined }).compile().build()
  await transport.sendMail({ envelope: { from: acc.email, to: [...to, ...cc, ...bcc] }, raw })
  // Gmail and Microsoft keep a copy in Sent themselves; other servers need one put there.
  if (acc.provider !== 'gmail' && acc.provider !== 'outlook') {
    const sent = await specialFolder(acc.id, '\\Sent').catch(() => null)
    if (sent) await (await client(acc.id)).append(sent, raw, ['\\Seen']).catch(() => undefined)
  }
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
}

const fail = (err: unknown): { ok: false; error: string } => ({ ok: false, error: err instanceof Error ? err.message : mailError(err) })

export function setupMail(): void {
  load()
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
    return accounts
  })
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
      await inFolder(id, folder, (c) => (on ? c.messageFlagsAdd(range, [flag], { uid: true }) : c.messageFlagsRemove(range, [flag], { uid: true })))
    })
  )
  ipcMain.handle(
    MAIL_IPC.move,
    wrap(async (id: string, folder: string, uids: unknown, to: string) => {
      const range = uidList(uids).join(',')
      const dest = to.startsWith('\\') ? await specialFolder(id, to) : to
      if (!dest) throw new Error(to === '\\Archive' ? 'This account has no Archive folder.' : "Can't find that folder.")
      if (range) await inFolder(id, folder, (c) => c.messageMove(range, dest, { uid: true }))
    })
  )
  ipcMain.handle(
    MAIL_IPC.remove,
    wrap(async (id: string, folder: string, uids: unknown) => {
      const range = uidList(uids).join(',')
      if (!range) return
      // Into the trash first; from the trash (or with no trash), for good.
      const trash = await specialFolder(id, '\\Trash')
      await inFolder(id, folder, async (c): Promise<unknown> => (trash && trash !== folder ? c.messageMove(range, trash, { uid: true }) : c.messageDelete(range, { uid: true })))
    })
  )
  ipcMain.handle(MAIL_IPC.send, wrap(async (d: Draft) => send(d)))
  ipcMain.handle(
    MAIL_IPC.saveAttachment,
    wrap(async (id: string, folder: string, uid: number, index: number) => {
      const a = await attachmentOf(id, folder, Number(uid), Number(index))
      const win = BrowserWindow.getFocusedWindow()
      const opts = { defaultPath: join(app.getPath('downloads'), a.name) }
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return ''
      await writeFile(r.filePath, a.content)
      return r.filePath
    })
  )
  ipcMain.handle(
    MAIL_IPC.openAttachment,
    wrap(async (id: string, folder: string, uid: number, index: number) => {
      const a = await attachmentOf(id, folder, Number(uid), Number(index))
      const dir = join(app.getPath('temp'), 'facet-elaris', randomBytes(4).toString('hex'))
      await mkdir(dir, { recursive: true })
      const p = join(dir, a.name)
      await writeFile(p, a.content)
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    })
  )
  app.on('before-quit', () => {
    for (const c of clients.values()) void c.then((x) => x.logout()).catch(() => undefined)
  })
}
