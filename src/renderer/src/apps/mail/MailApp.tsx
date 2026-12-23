import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import {
  Archive,
  ChevronDown,
  Clock,
  CloudOff,
  Download,
  File as FileIcon,
  FileText,
  Folder as FolderIcon,
  FolderTree,
  Forward,
  Image as ImageIcon,
  Inbox,
  Loader2,
  MailOpen,
  Mail,
  Paperclip,
  PenSquare,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  Star,
  Trash2,
  UserPlus,
  X,
  type LucideIcon
} from 'lucide-react'
import { formatSize } from '@shared/fs'
import { formatAddress, type Account, type Address, type Draft, type Folder, type MessageFull, type MessageSummary, type OutboxItem, type Signature } from '@shared/mail'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { Menu, type MenuEntry } from '../../components/Menu'
import { Select } from '../../components/Select'
import { TitleBar } from '../../components/TitleBar'
import { isTyping, useAppKeys } from '../../hooks/useShortcuts'
import { useStore } from '../../store'
import { AccountDialog, OAuthDialog } from './AccountDialogs'
import { cleanSignature, SettingsDialog } from './SettingsDialog'

/**
 * Elaris, the email client: a rail of folders, the message list, and the message. Accounts are IMAP/SMTP
 * (password or Microsoft/Google sign-in); the main process does the talking (see main/mail.ts).
 */

const LAST = 'facet.elaris.last'
const SPECIAL_ICON: Record<string, LucideIcon> = { '\\Inbox': Inbox, '\\Flagged': Star, '\\Drafts': FileText, '\\Sent': Send, '\\Archive': Archive, '\\All': Archive, '\\Junk': ShieldAlert, '\\Trash': Trash2 }
const RAIL_SPECIALS = ['\\Inbox', '\\Flagged', '\\Drafts', '\\Sent', '\\Archive', '\\All', '\\Junk', '\\Trash']

const timeFmt = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const longFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' })

function shortDate(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return timeFmt.format(d)
  if (d.getFullYear() === now.getFullYear()) return dayFmt.format(d)
  return fullFmt.format(d)
}

const who = (a: Address | undefined): string => a?.name || a?.address || 'Unknown'
const addrText = formatAddress

/** A message's plain text; for one that only has HTML, the text of the page (parsed, never shown or run). */
function plainText(m: MessageFull): string {
  if (m.text || !m.html) return m.text || ''
  const doc = new DOMParser().parseFromString(m.html.slice(0, 2_000_000), 'text/html')
  for (const el of doc.querySelectorAll('script, style, head, title, template')) el.remove()
  const breaks = new Set(['BR', 'P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR'])
  let out = ''
  const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  while (walk.nextNode()) {
    const n = walk.currentNode
    if (n.nodeType === Node.TEXT_NODE) out += (n.nodeValue ?? '').replace(/\s+/g, ' ')
    else if (breaks.has((n as Element).tagName)) out += '\n'
  }
  return out.replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
const initials = (s: string): string =>
  s
    .replace(/<.*>/, '')
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('') || '?'

type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** Email HTML made safe: no scripts, forms or remote content unless asked; links open in the browser. */
function cleanHtml(html: string, images: boolean): string {
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
  })
  const body = DOMPurify.sanitize(html, { WHOLE_DOCUMENT: false, FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base'], FORBID_ATTR: ['srcset'] })
  DOMPurify.removeHook('afterSanitizeAttributes')
  const img = images ? 'img-src data: https: http:;' : 'img-src data:;'
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${img} style-src 'unsafe-inline'; font-src data:"><style>body{margin:0;padding:18px 22px;font:14px/1.5 'Segoe UI',system-ui,sans-serif;color:#1c1c28;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}a{color:#4f46e5}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #d4d4e0;color:#55556a}pre{white-space:pre-wrap}</style></head><body>${body}</body></html>`
}

const quote = (m: MessageFull): string =>
  `\n\nOn ${longFmt.format(new Date(m.date))}, ${addrText(m.from)} wrote:\n${plainText(m).split(/\r?\n/).map((l) => `> ${l}`).join('\n')}`

export default function MailApp() {
  const launch = useStore((s) => s.launch)
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [accountId, setAccountId] = useState<string>('')
  const [folders, setFolders] = useState<Folder[]>([])
  const [folder, setFolder] = useState('INBOX')
  const [messages, setMessages] = useState<MessageSummary[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [open, setOpen] = useState<MessageFull | null>(null)
  const [openError, setOpenError] = useState('')
  const [images, setImages] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [adding, setAdding] = useState(false)
  const [oauthOpen, setOauthOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [signatures, setSignatures] = useState<Signature[]>([])
  const [outbox, setOutbox] = useState<OutboxItem[]>([])
  const [outboxOpen, setOutboxOpen] = useState<{ x: number; y: number } | null>(null)
  /** Accounts that can't reach their server (reading what's saved on this PC). */
  const [offline, setOffline] = useState<Set<string>>(new Set())
  const [allFolders, setAllFolders] = useState<{ x: number; y: number } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const say = (text: string, error = false): void => setNotice({ text, error })
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), notice.error ? 7000 : 3500)
    return () => clearTimeout(t)
  }, [notice])

  // ---------- accounts and folders ----------

  useEffect(() => {
    void window.facet.mail.accounts().then((list) => {
      setAccounts(list)
      const last = localStorage.getItem(LAST)
      setAccountId(list.find((a) => a.id === last)?.id ?? list[0]?.id ?? '')
      if (!list.length) setAdding(true)
    })
  }, [])

  const account = accounts?.find((a) => a.id === accountId)

  // Signatures, the Outbox, and which accounts are offline.
  useEffect(() => {
    void window.facet.mail.signatures().then(setSignatures)
    void window.facet.mail.outbox().then(setOutbox)
    const offOutbox = window.facet.mail.onOutbox(setOutbox)
    const offStatus = window.facet.mail.onStatus((s) =>
      setOffline((set) => {
        const next = new Set(set)
        if (s.offline) next.add(s.accountId)
        else next.delete(s.accountId)
        return next
      })
    )
    const online = (): void => window.facet.mail.online()
    window.addEventListener('online', online)
    return () => (offOutbox(), offStatus(), window.removeEventListener('online', online))
  }, [])

  const loadFolders = useCallback(async (id: string) => {
    const r = (await window.facet.mail.folders(id)) as Result<Folder[]>
    if (r.ok) setFolders(r.value)
    else setListError(r.error)
  }, [])

  useEffect(() => {
    if (!accountId) return
    localStorage.setItem(LAST, accountId)
    setFolders([])
    setFolder('INBOX')
    void loadFolders(accountId)
  }, [accountId, loadFolders])

  // ---------- the list ----------

  const loadList = useCallback(
    async (keep = false) => {
      if (!accountId) return
      setLoading(true)
      setListError('')
      const r = (await window.facet.mail.list(accountId, folder, 0)) as Result<{ messages: MessageSummary[]; more: boolean }>
      setLoading(false)
      if (!r.ok) {
        setListError(r.error)
        setMessages([])
        return
      }
      setMessages(r.value.messages)
      setMore(r.value.more)
      if (!keep) {
        setSelected(null)
        setOpen(null)
        listRef.current?.scrollTo({ top: 0 })
      }
    },
    [accountId, folder]
  )

  useEffect(() => {
    setQuery('')
    void loadList()
  }, [loadList])

  const loadMore = async (): Promise<void> => {
    const r = (await window.facet.mail.list(accountId, folder, messages.length)) as Result<{ messages: MessageSummary[]; more: boolean }>
    if (r.ok) {
      setMessages((m) => [...m, ...r.value.messages])
      setMore(r.value.more)
    }
  }

  const runSearch = async (): Promise<void> => {
    const q = query.trim()
    if (!q) return void loadList()
    setSearching(true)
    const r = (await window.facet.mail.search(accountId, folder, q)) as Result<{ messages: MessageSummary[]; total: number }>
    setSearching(false)
    if (!r.ok) return say(r.error, true)
    setMessages(r.value.messages)
    setMore(false)
    setSelected(null)
    setOpen(null)
    if (r.value.total > r.value.messages.length) say(`Showing the newest ${r.value.messages.length} of ${r.value.total} matches`)
  }

  // New mail while Elaris is open: the server tells the connection idling on this folder.
  useEffect(
    () =>
      window.facet.mail.onChanged((c) => {
        if (c.accountId !== accountId) return
        if (c.folder === folder && !query.trim()) void loadList(true)
        void loadFolders(accountId)
      }),
    [accountId, folder, query, loadList, loadFolders]
  )

  // Back online: the list (and folders) come from the server again.
  const wasOffline = useRef(false)
  const isOffline = offline.has(accountId)
  useEffect(() => {
    if (wasOffline.current && !isOffline) {
      void loadList(true)
      void loadFolders(accountId)
    }
    wasOffline.current = isOffline
  }, [isOffline, accountId, loadList, loadFolders])
  useEffect(() => {
    if (!outbox.length) setOutboxOpen(null)
  }, [outbox.length])

  // ---------- one message ----------

  const openMessage = async (uid: number): Promise<void> => {
    setSelected(uid)
    setImages(false)
    setOpenError('')
    setOpen(null)
    const r = (await window.facet.mail.message(accountId, folder, uid)) as Result<MessageFull>
    if (!r.ok) return setOpenError(r.error)
    setOpen(r.value)
    setMessages((list) => list.map((m) => (m.uid === uid ? { ...m, seen: true } : m)))
  }

  const act = async (r: Promise<Result<void>>, done: string, removeUid?: number): Promise<void> => {
    const res = await r
    if (!res.ok) return say(res.error, true)
    if (done) say(done)
    if (removeUid !== undefined) {
      const i = messages.findIndex((m) => m.uid === removeUid)
      const rest = messages.filter((m) => m.uid !== removeUid)
      setMessages(rest)
      const next = rest[Math.min(i, rest.length - 1)]
      if (next && selected === removeUid) void openMessage(next.uid)
      else if (!next) {
        setSelected(null)
        setOpen(null)
      }
    }
    void loadFolders(accountId)
  }

  const setFlag = (m: MessageSummary, flag: '\\Seen' | '\\Flagged', on: boolean): void => {
    setMessages((list) => list.map((x) => (x.uid === m.uid ? { ...x, ...(flag === '\\Seen' ? { seen: on } : { flagged: on }) } : x)))
    if (open?.uid === m.uid) setOpen({ ...open, ...(flag === '\\Seen' ? { seen: on } : { flagged: on }) })
    void window.facet.mail.flag(accountId, folder, [m.uid], flag, on).then((r: Result<void>) => {
      if (r.ok) return void loadFolders(accountId)
      // It didn't happen (offline, say): put it back the way it was.
      say(r.error, true)
      setMessages((list) => list.map((x) => (x.uid === m.uid ? { ...x, ...(flag === '\\Seen' ? { seen: !on } : { flagged: !on }) } : x)))
      setOpen((o) => (o?.uid === m.uid ? { ...o, ...(flag === '\\Seen' ? { seen: !on } : { flagged: !on }) } : o))
    })
  }
  const archive = (m: MessageSummary): Promise<void> => act(window.facet.mail.move(accountId, folder, [m.uid], '\\Archive'), 'Archived', m.uid)
  const trash = (m: MessageSummary): Promise<void> => act(window.facet.mail.remove(accountId, folder, [m.uid]), currentSpecial === '\\Trash' ? 'Deleted' : 'Moved to Trash', m.uid)
  const moveTo = (m: MessageSummary, path: string): Promise<void> => act(window.facet.mail.move(accountId, folder, [m.uid], path), `Moved to ${folders.find((f) => f.path === path)?.name ?? path}`, m.uid)

  // ---------- writing ----------

  /** A new draft from the current account, with its signature for new mail or for replies. */
  const blank = (over: Partial<Draft> = {}, kind: 'new' | 'reply' = 'new'): Draft => ({
    accountId,
    to: '',
    cc: '',
    bcc: '',
    subject: '',
    text: '',
    attachments: [],
    signatureId: (kind === 'new' ? account?.signatureNew : account?.signatureReply) ?? '',
    ...over
  })
  const reply = (m: MessageFull, all: boolean): void => {
    const me = account?.email.toLowerCase()
    const to = (m.replyTo.length ? m.replyTo : [m.from]).map(addrText)
    const cc = all ? [...m.to, ...m.cc].filter((a) => a.address.toLowerCase() !== me && !to.some((t) => t.includes(a.address))).map(addrText) : []
    setDraft(
      blank({
        to: to.join(', '),
        cc: cc.join(', '),
        subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
        quote: quote(m),
        inReplyTo: m.messageId || undefined,
        references: [...m.references, m.messageId].filter(Boolean)
      }, 'reply')
    )
  }
  const forward = (m: MessageFull): void =>
    setDraft(
      blank({
        subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`,
        quote: `\n\n---------- Forwarded message ----------\nFrom: ${addrText(m.from)}\nDate: ${longFmt.format(new Date(m.date))}\nSubject: ${m.subject}\nTo: ${m.to.map(addrText).join(', ')}\n\n${plainText(m)}`
      }, 'reply')
    )

  // mailto: links from Windows (Elaris as the default e-mail app), and on launch.
  const openMailto = useCallback(
    (link: string) => {
      try {
        const u = new URL(link)
        const p = u.searchParams
        setDraft({ accountId, to: decodeURIComponent(u.pathname), cc: p.get('cc') ?? '', bcc: p.get('bcc') ?? '', subject: p.get('subject') ?? '', text: p.get('body') ?? '', attachments: [], signatureId: account?.signatureNew ?? '' })
      } catch {
        /* not a link */
      }
    },
    [accountId, account?.signatureNew]
  )
  // Files sent to Elaris (on its command line): a new message with them attached.
  const openWithFiles = useCallback(
    (files: string[]) => {
      const link = files.find((f) => /^mailto:/i.test(f))
      const attach = files.filter((f) => /^([a-z]:[\\/]|\\\\)/i.test(f))
      if (link) openMailto(link)
      if (attach.length) {
        const names = attach.map((p) => p.split(/[\\/]/).pop()).join(', ')
        setDraft((d) => (d && link ? { ...d, attachments: [...d.attachments, ...attach] } : { ...blank({ subject: names.length > 80 ? `${attach.length} files` : names }), attachments: attach }))
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openMailto, accountId, account?.signatureNew]
  )
  const handled = useRef(false)
  useEffect(() => {
    if (handled.current || !accountId) return
    handled.current = true
    openWithFiles(launch.files)
  }, [accountId, launch.files, openWithFiles])
  useEffect(() => window.facet.onOpenFiles(openWithFiles), [openWithFiles])

  // ---------- keys ----------

  const index = messages.findIndex((m) => m.uid === selected)
  useAppKeys((e) => {
    if (isTyping(e) || draft || adding || oauthOpen || settingsOpen) return false
    const k = e.key
    const ctrl = e.ctrlKey || e.metaKey
    const m = messages[index]
    if (ctrl && k.toLowerCase() === 'n') setDraft(blank())
    else if (k === 'ArrowDown' || k === 'j') messages[index + 1] && void openMessage(messages[index + 1].uid)
    else if (k === 'ArrowUp' || k === 'k') index > 0 && void openMessage(messages[index - 1].uid)
    else if (k === 'Delete' && m) void trash(m)
    else if (k === 'e' && m) void archive(m)
    else if (k === 'r' && open) reply(open, false)
    else if (k === 'a' && open) reply(open, true)
    else if (k === 'f' && open) forward(open)
    else if (k === 'u' && m) setFlag(m, '\\Seen', !m.seen)
    else if (k === 's' && m) setFlag(m, '\\Flagged', !m.flagged)
    else if (ctrl && k.toLowerCase() === 'f') document.querySelector<HTMLInputElement>('.mail-search input')?.focus()
    else if (k === 'F5') {
      void loadList(true)
      void loadFolders(accountId)
    } else return false
    return true
  })

  // ---------- render ----------

  const currentSpecial = folders.find((f) => f.path === folder)?.special
  const railFolders = useMemo(() => {
    const out: Folder[] = []
    for (const s of RAIL_SPECIALS) {
      const f = folders.find((x) => x.special === s)
      // Gmail has both All Mail and (no) Archive: show one archive button.
      if (f && !(s === '\\All' && out.some((x) => x.special === '\\Archive'))) out.push(f)
    }
    if (!out.length) out.push({ path: 'INBOX', name: 'Inbox', special: '\\Inbox', unread: 0, total: 0, depth: 0 })
    return out
  }, [folders])
  const folderName = folders.find((f) => f.path === folder)?.name ?? (folder === 'INBOX' ? 'Inbox' : folder)

  if (accounts === null) return <TitleBar />

  const messageMenu = (e: React.MouseEvent, m: MessageSummary): void => {
    e.preventDefault()
    setMenu({
      x: e.clientX,
      y: e.clientY,
      entries: [
        { label: m.seen ? 'Mark as unread' : 'Mark as read', icon: m.seen ? Mail : MailOpen, run: () => setFlag(m, '\\Seen', !m.seen), keys: 'U' },
        { label: m.flagged ? 'Remove star' : 'Star', icon: Star, run: () => setFlag(m, '\\Flagged', !m.flagged), keys: 'S' },
        null,
        { label: 'Archive', icon: Archive, run: () => archive(m), keys: 'E' },
        {
          label: 'Move to',
          icon: FolderIcon,
          sub: folders.filter((f) => f.path !== folder).map((f) => ({ label: `${'  '.repeat(f.depth)}${f.name}`, icon: SPECIAL_ICON[f.special ?? ''] ?? FolderIcon, run: () => moveTo(m, f.path) }))
        },
        { label: currentSpecial === '\\Trash' ? 'Delete for good' : 'Delete', icon: Trash2, run: () => trash(m), keys: 'Del', danger: true }
      ]
    })
  }

  return (
    <>
      <TitleBar>{account && <span className="mail-title-account">{account.email}</span>}</TitleBar>
      <main className="content mail-app" onClick={() => (menu || allFolders || outboxOpen) && (setMenu(null), setAllFolders(null), setOutboxOpen(null))}>
        {/* ---------- the rail ---------- */}
        <nav className="mail-rail" aria-label="Accounts and folders">
          {accounts.map((a) => (
            <button
              key={a.id}
              className={`mail-avatar${a.id === accountId ? ' on' : ''}`}
              onClick={() => setAccountId(a.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu({
                  x: e.clientX,
                  y: e.clientY,
                  entries: [
                    { label: a.email, icon: Mail, disabled: true },
                    null,
                    ...(a.auth === 'oauth' ? [{ label: 'Sign in again', icon: RefreshCw, run: async () => {
                      const r = (await window.facet.mail.signIn(a.provider === 'gmail' ? 'google' : 'microsoft', a.email)) as Result<Account[]>
                      say(r.ok ? 'Signed in' : r.error, !r.ok)
                    } }] : []),
                    {
                      label: 'Remove account',
                      icon: Trash2,
                      danger: true,
                      run: async () => {
                        const list = await window.facet.mail.removeAccount(a.id)
                        setAccounts(list)
                        if (a.id === accountId) setAccountId(list[0]?.id ?? '')
                        if (!list.length) setAdding(true)
                      }
                    }
                  ]
                })
              }}
              title={a.email}
              aria-label={a.email}
            >
              {initials(a.name || a.email)}
            </button>
          ))}
          <div className="mail-rail-sep" />
          {railFolders.map((f) => {
            const Icon = SPECIAL_ICON[f.special ?? ''] ?? FolderIcon
            return (
              <button key={f.path} className={`mail-rail-btn${folder === f.path ? ' on' : ''}`} onClick={() => setFolder(f.path)} title={f.unread ? `${f.name} (${f.unread} unread)` : f.name} aria-label={f.name}>
                <Icon size={18} />
                {f.unread > 0 && f.special !== '\\Sent' && f.special !== '\\Trash' && f.special !== '\\Drafts' && <span className="mail-badge">{f.unread > 99 ? '99+' : f.unread}</span>}
              </button>
            )
          })}
          <button
            className={`mail-rail-btn${railFolders.some((f) => f.path === folder) ? '' : ' on'}`}
            onClick={(e) => {
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              setAllFolders(allFolders ? null : { x: r.right + 6, y: r.top })
            }}
            title="All folders"
            aria-label="All folders"
          >
            <FolderTree size={18} />
          </button>
          <span className="spacer" />
          <button className="mail-rail-btn compose" onClick={() => setDraft(blank())} disabled={!account} title="New message (Ctrl+N)" aria-label="New message">
            <PenSquare size={18} />
          </button>
          <button className="mail-rail-btn" onClick={() => setAdding(true)} title="Add an account" aria-label="Add an account">
            <UserPlus size={18} />
          </button>
          {outbox.length > 0 && (
            <button
              className={`mail-rail-btn${outboxOpen ? ' on' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                setOutboxOpen(outboxOpen ? null : { x: r.right + 6, y: r.bottom })
              }}
              title={`Outbox (${outbox.length} waiting)`}
              aria-label={`Outbox, ${outbox.length} waiting`}
            >
              <Clock size={18} />
              <span className="mail-badge outbox">{outbox.length}</span>
            </button>
          )}
          <button className="mail-rail-btn" onClick={() => setSettingsOpen(true)} title="Mail settings (signatures, offline, sign-in)" aria-label="Mail settings">
            <Settings2 size={18} />
          </button>
        </nav>

        {allFolders && (
          <div className="mail-folders-pop context-menu" style={{ left: allFolders.x, top: Math.min(allFolders.y, window.innerHeight - 380) }} onClick={(e) => e.stopPropagation()}>
            {folders.map((f) => {
              const Icon = SPECIAL_ICON[f.special ?? ''] ?? FolderIcon
              return (
                <button key={f.path} className={`menu-item${f.path === folder ? ' on' : ''}`} style={{ paddingLeft: 10 + f.depth * 14 }} onClick={() => (setFolder(f.path), setAllFolders(null))}>
                  <Icon size={15} />
                  <span>{f.name}</span>
                  {f.unread > 0 && <kbd>{f.unread}</kbd>}
                </button>
              )
            })}
          </div>
        )}

        {outboxOpen && (
          <div className="mail-outbox-pop context-menu" style={{ left: outboxOpen.x, bottom: Math.max(8, window.innerHeight - outboxOpen.y) }} onClick={(e) => e.stopPropagation()}>
            <div className="mail-outbox-head">
              <strong>Outbox</strong>
              <span className="dim">Goes out when you're back online</span>
            </div>
            {outbox.map((o) => (
              <div key={o.id} className="mail-outbox-item">
                <div className="mail-outbox-text">
                  <span className="mail-outbox-subject">{o.subject || '(no subject)'}</span>
                  <span className="dim">To {o.to}</span>
                  <span className={o.error && o.error !== 'Waiting for the network' ? 'field-error' : 'dim'}>{o.error ?? `Waiting since ${timeFmt.format(new Date(o.queued))}`}</span>
                </div>
                <button className="icon-btn" onClick={() => void window.facet.mail.outboxRemove(o.id)} title="Delete (it won't be sent)" aria-label={`Delete ${o.subject || 'message'} from the Outbox`}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <div className="mail-outbox-foot">
              <button
                className="btn"
                onClick={async () => {
                  const r = (await window.facet.mail.outboxSend()) as Result<void>
                  if (!r.ok) say(r.error, true)
                }}
              >
                <Send size={14} /> Send now
              </button>
            </div>
          </div>
        )}

        {/* ---------- the list ---------- */}
        <section className="mail-list" aria-label={folderName}>
          <div className="mail-list-head">
            <h2>{folderName}</h2>
            <button className="icon-btn" onClick={() => (void loadList(true), void loadFolders(accountId))} title="Refresh (F5)" aria-label="Refresh">
              {loading ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
            </button>
          </div>
          <form
            className="mail-search"
            onSubmit={(e) => {
              e.preventDefault()
              void runSearch()
            }}
          >
            {searching ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
            <input value={query} onChange={(e) => (setQuery(e.target.value), !e.target.value && void loadList())} placeholder={`Search ${folderName}`} aria-label="Search this folder" spellCheck={false} />
            {query && (
              <button type="button" className="icon-btn" onClick={() => (setQuery(''), void loadList())} aria-label="Clear search">
                <X size={13} />
              </button>
            )}
          </form>
          {offline.has(accountId) && (
            <div className="mail-offline" role="status">
              <CloudOff size={14} />
              <span>Offline: showing mail saved on this PC.{outbox.length > 0 ? ` ${outbox.length} waiting in the Outbox.` : ' Mail you send waits in the Outbox.'}</span>
            </div>
          )}
          <div className="mail-items" ref={listRef} role="listbox" aria-label="Messages">
            {listError ? (
              <div className="mail-empty error">
                <p>{listError}</p>
                <button className="btn" onClick={() => (void loadFolders(accountId), void loadList())}>
                  Try again
                </button>
              </div>
            ) : !messages.length && !loading ? (
              <div className="mail-empty">
                <Inbox size={26} />
                <p>{query ? 'Nothing matches.' : account ? 'No messages here.' : 'Add an account to see your mail.'}</p>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.uid}
                  role="option"
                  aria-selected={m.uid === selected}
                  tabIndex={0}
                  className={`mail-item${m.uid === selected ? ' on' : ''}${m.seen ? '' : ' unread'}`}
                  onClick={() => void openMessage(m.uid)}
                  onContextMenu={(e) => messageMenu(e, m)}
                >
                  <div className="mail-item-top">
                    {!m.seen && <span className="mail-dot" aria-label="Unread" />}
                    <span className="mail-from">{currentSpecial === '\\Sent' || currentSpecial === '\\Drafts' ? `To: ${who(m.to[0])}` : who(m.from)}</span>
                    <span className="mail-date">{shortDate(m.date)}</span>
                  </div>
                  <div className="mail-item-sub">
                    <span className="mail-subject">{m.subject || '(no subject)'}</span>
                    {m.attachments && <Paperclip size={12} />}
                    <button
                      className={`mail-star${m.flagged ? ' on' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setFlag(m, '\\Flagged', !m.flagged)
                      }}
                      aria-label={m.flagged ? 'Remove star' : 'Star'}
                    >
                      <Star size={13} />
                    </button>
                  </div>
                </div>
              ))
            )}
            {more && !query && (
              <button className="btn mail-more" onClick={loadMore}>
                Load older messages
              </button>
            )}
          </div>
        </section>

        {/* ---------- the message (or a new one) ---------- */}
        <section className="mail-reader">
          {draft ? (
            <Compose
              draft={draft}
              accounts={accounts}
              signatures={signatures}
              onChange={setDraft}
              onClose={() => setDraft(null)}
              onSent={(queued) => (setDraft(null), say(queued ? "You're offline: it's in the Outbox and goes out when you're back." : 'Sent'))}
            />
          ) : open ? (
            <>
              <div className="mail-actions">
                <button className="tool-btn labeled" onClick={() => reply(open, false)} title="Reply (R)">
                  <Reply size={15} /> Reply
                </button>
                <button className="tool-btn labeled" onClick={() => reply(open, true)} title="Reply all (A)">
                  <ReplyAll size={15} /> Reply all
                </button>
                <button className="tool-btn labeled" onClick={() => forward(open)} title="Forward (F)">
                  <Forward size={15} /> Forward
                </button>
                <span className="spacer" />
                <button className="icon-btn" onClick={() => archive(open)} title="Archive (E)" aria-label="Archive">
                  <Archive size={16} />
                </button>
                <button className="icon-btn" onClick={() => setFlag(open, '\\Seen', false)} title="Mark as unread (U)" aria-label="Mark as unread">
                  <Mail size={16} />
                </button>
                <button className={`icon-btn${open.flagged ? ' starred' : ''}`} onClick={() => setFlag(open, '\\Flagged', !open.flagged)} title="Star (S)" aria-label="Star">
                  <Star size={16} />
                </button>
                <button className="icon-btn" onClick={() => trash(open)} title="Delete (Del)" aria-label="Delete">
                  <Trash2 size={16} />
                </button>
              </div>
              <div className="mail-head">
                <h1>{open.subject || '(no subject)'}</h1>
                <div className="mail-head-row">
                  <span className="mail-avatar static">{initials(who(open.from))}</span>
                  <div className="mail-head-who">
                    <div>
                      <strong>{who(open.from)}</strong> <span className="dim">{open.from.name ? `<${open.from.address}>` : ''}</span>
                    </div>
                    <div className="dim">
                      To {open.to.map(who).join(', ') || '—'}
                      {open.cc.length > 0 && ` · Cc ${open.cc.map(who).join(', ')}`}
                    </div>
                  </div>
                  <span className="dim mail-head-date">{longFmt.format(new Date(open.date))}</span>
                </div>
              </div>
              {!images && /<img[^>]+src=["']?https?:/i.test(open.html) && (
                <div className="mail-images-bar">
                  <ImageIcon size={14} /> Pictures from the web are hidden, so the sender can't tell you opened this.
                  <button className="link-btn" onClick={() => setImages(true)}>
                    Show pictures
                  </button>
                </div>
              )}
              {open.attachmentList.length > 0 && (
                <div className="mail-attachments">
                  {open.attachmentList.map((a) => (
                    <div key={a.index} className="mail-attachment">
                      <FileIcon size={15} />
                      <button className="mail-attachment-name" onClick={async () => {
                        const r = (await window.facet.mail.openAttachment(accountId, folder, open.uid, a.index)) as Result<void>
                        if (!r.ok) say(r.error, true)
                      }} title={`Open ${a.filename}`}>
                        {a.filename}
                      </button>
                      <span className="dim">{formatSize(a.size)}</span>
                      <button
                        className="icon-btn"
                        onClick={async () => {
                          const r = (await window.facet.mail.saveAttachment(accountId, folder, open.uid, a.index)) as Result<string>
                          if (!r.ok) say(r.error, true)
                          else if (r.value) say(`Saved ${r.value.split(/[\\/]/).pop()}`)
                        }}
                        aria-label={`Save ${a.filename}`}
                        title="Save"
                      >
                        <Download size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <iframe
                key={`${open.uid}|${images}`}
                className="mail-body"
                title={open.subject}
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                srcDoc={cleanHtml(open.html || `<pre>${open.text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)}</pre>`, images)}
              />
            </>
          ) : (
            <div className="mail-empty big">
              {openError ? (
                <p className="field-error">{openError}</p>
              ) : selected !== null ? (
                <Loader2 size={22} className="spin" />
              ) : (
                <>
                  <AppIcon app="mail" size={56} tile />
                  <p>{account ? 'Pick a message to read it.' : `Add an account to start using ${APPS.mail.short}.`}</p>
                  {!account && (
                    <button className="btn primary" onClick={() => setAdding(true)}>
                      <Plus size={14} /> Add account
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </section>

        {notice && (
          <p className={`mail-notice${notice.error ? ' error' : ''}`} role="status">
            {notice.text}
          </p>
        )}
        {menu && <Menu entries={menu.entries} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
        {adding && (
          <AccountDialog
            first={!accounts.length}
            onCancel={() => setAdding(false)}
            onOAuthSettings={() => setOauthOpen(true)}
            onAdded={(list) => {
              setAccounts(list)
              setAccountId(list[list.length - 1]?.id ?? '')
              setAdding(false)
            }}
          />
        )}
        {settingsOpen && (
          <SettingsDialog
            accounts={accounts}
            onAccounts={setAccounts}
            onSignIn={() => setOauthOpen(true)}
            onClose={() => {
              setSettingsOpen(false)
              void window.facet.mail.signatures().then(setSignatures)
            }}
          />
        )}
        {oauthOpen && <OAuthDialog onClose={() => setOauthOpen(false)} />}
      </main>
    </>
  )
}

function Compose({
  draft,
  accounts,
  signatures,
  onChange,
  onClose,
  onSent
}: {
  draft: Draft
  accounts: Account[]
  signatures: Signature[]
  onChange(d: Draft): void
  onClose(): void
  onSent(queued: boolean): void
}) {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [showCc, setShowCc] = useState(!!(draft.cc || draft.bcc))
  const [showQuote, setShowQuote] = useState(false)
  /** The signature was picked by hand: switching From doesn't change it. */
  const [sigPicked, setSigPicked] = useState(false)
  const set = (patch: Partial<Draft>): void => onChange({ ...draft, ...patch })
  const sig = signatures.find((s) => s.id === draft.signatureId)
  const isReply = !!draft.quote
  /** The text box grows with what's typed, so the signature stays right under it. */
  const grow = (el: HTMLTextAreaElement | null): void => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `px`
  }
  useLayoutEffect(() => grow(bodyRef.current), [draft.text])
  const toRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    // Replies start in the text, above the quote; new messages in "To".
    if (draft.to) {
      bodyRef.current?.focus()
      bodyRef.current?.setSelectionRange(0, 0)
    } else toRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const send = async (): Promise<void> => {
    if (!draft.to.trim() && !draft.cc.trim() && !draft.bcc.trim()) return setError('Add someone to send it to.')
    setSending(true)
    setError('')
    const r = (await window.facet.mail.send(draft)) as Result<{ queued: boolean }>
    setSending(false)
    if (r.ok) onSent(r.value.queued)
    else setError(r.error)
  }

  return (
    <form
      className="mail-compose"
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault()
          void send()
        } else if (e.key === 'Escape' && !(e.target as HTMLElement).closest('.select, .select-list')) onClose()
      }}
    >
      <div className="mail-actions">
        <button type="submit" className="btn primary" disabled={sending} title="Send (Ctrl+Enter)">
          {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Send
        </button>
        <button
          type="button"
          className="tool-btn labeled"
          onClick={async () => {
            const files = await window.facet.fs.pick({ multi: true })
            if (files.length) set({ attachments: [...draft.attachments, ...files] })
          }}
        >
          <Paperclip size={15} /> Attach
        </button>
        <span className="spacer" />
        <button type="button" className="icon-btn" onClick={onClose} title="Discard (Esc)" aria-label="Discard">
          <Trash2 size={16} />
        </button>
      </div>
      {accounts.length > 1 && (
        <label className="mail-field">
          <span>From</span>
          <Select
            aria-label="Send from"
            value={draft.accountId}
            onChange={(v) => {
              const a = accounts.find((x) => x.id === v)
              set({ accountId: v, ...(sigPicked ? {} : { signatureId: (isReply ? a?.signatureReply : a?.signatureNew) ?? '' }) })
            }}
            options={accounts.map((a) => ({ value: a.id, label: a.email }))}
          />
        </label>
      )}
      <label className="mail-field">
        <span>To</span>
        <input ref={toRef} value={draft.to} onChange={(e) => set({ to: e.target.value })} placeholder="name@example.com, …" spellCheck={false} />
        {!showCc && (
          <button type="button" className="link-btn" onClick={() => setShowCc(true)}>
            Cc / Bcc <ChevronDown size={12} />
          </button>
        )}
      </label>
      {showCc && (
        <>
          <label className="mail-field">
            <span>Cc</span>
            <input value={draft.cc} onChange={(e) => set({ cc: e.target.value })} spellCheck={false} />
          </label>
          <label className="mail-field">
            <span>Bcc</span>
            <input value={draft.bcc} onChange={(e) => set({ bcc: e.target.value })} spellCheck={false} />
          </label>
        </>
      )}
      <label className="mail-field">
        <span>Subject</span>
        <input value={draft.subject} onChange={(e) => set({ subject: e.target.value })} />
      </label>
      {draft.attachments.length > 0 && (
        <div className="mail-attachments">
          {draft.attachments.map((p) => (
            <div key={p} className="mail-attachment">
              <Paperclip size={14} />
              <span className="mail-attachment-name">{p.split(/[\\/]/).pop()}</span>
              <button type="button" className="icon-btn" onClick={() => set({ attachments: draft.attachments.filter((x) => x !== p) })} aria-label="Remove attachment">
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="mail-compose-body">
        <textarea ref={bodyRef} className="mail-text" value={draft.text} onChange={(e) => set({ text: e.target.value })} onInput={(e) => grow(e.currentTarget)} aria-label="Message" spellCheck />
        {sig && (
          <div className="mail-sig-preview" aria-label="Signature">
            <span className="dim">-- </span>
            {/* Cleaned when saved and again here; only formatting, links and pasted pictures. */}
            <div dangerouslySetInnerHTML={{ __html: cleanSignature(sig.html) || sig.text }} />
          </div>
        )}
        {draft.quote !== undefined && draft.quote !== '' && (
          <div className="mail-quote">
            <button type="button" className="link-btn" onClick={() => setShowQuote(!showQuote)} aria-expanded={showQuote}>
              <ChevronDown size={12} style={{ transform: showQuote ? 'rotate(180deg)' : undefined }} /> {showQuote ? 'Hide' : 'Show'} {draft.subject.startsWith('Fwd') ? 'forwarded message' : 'quoted text'}
            </button>
            <button type="button" className="link-btn" onClick={() => set({ quote: '' })}>
              Remove
            </button>
            {showQuote && <textarea className="mail-text quote" value={draft.quote.replace(/^\n+/, '')} onChange={(e) => set({ quote: `\n\n${e.target.value}` })} aria-label="Quoted text" spellCheck={false} />}
          </div>
        )}
      </div>
      <div className="mail-compose-foot">
        <span className="mail-sig-chip">
          <span className="dim">Signature</span>
          <Select
            aria-label="Signature"
            value={draft.signatureId ?? ''}
            onChange={(v) => (setSigPicked(true), set({ signatureId: v }))}
            options={[{ value: '', label: 'None' }, ...signatures.map((s) => ({ value: s.id, label: s.name }))]}
          />
        </span>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
