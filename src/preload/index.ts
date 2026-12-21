import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type AppId, type LaunchInfo, type Settings, type WindowControl } from '@shared/types'
import { FS_IPC, type FileEntry, type FileStat, type ListResult, type OpResult, type Place, type Properties, type ShellDialog } from '@shared/fs'
import { VEXA_IPC, type CompareResult, type GitStatus, type Clash, type ClashChoice, type DuplicateResult, type HashAlgorithm, type RecycledItem, type UsageNode, type UsageProgress } from '@shared/vexa'
import { ARCHIVE_IPC, type ArchiveProgress, type CreateOptions } from '@shared/archive'
import { SEARCH_IPC, type SearchEvent, type SearchRequest } from '@shared/search'
import { OFFICE_IPC, type ContentEvent, type ContentRequest, type OfficePreview } from '@shared/office'
import { JOBS_IPC, type JobInfo } from '@shared/jobs'
import { UPDATE_IPC, type UpdateState } from '@shared/updates'
import { HUB_IPC, RECENT_IPC, type HubStatus, type RecentEntry } from '@shared/recent'
import { NET_IPC, type MapOptions, type NetworkInfo } from '@shared/network'
import { MUSIC_IPC, type LibraryState, type Playlist, type Track } from '@shared/music'
import { MAIL_IPC, type Account, type AccountInput, type Draft, type Folder, type ListPage, type MailSettings, type MailStatus, type MessageFull, type OAuthSettings, type OutboxItem, type Signature } from '@shared/mail'

type MailResult<T> = { ok: true; value: T } | { ok: false; error: string }
import { MEDIA_IPC, type MediaInfo, type ResumeEntry } from '@shared/media'
import { EDITOR_IPC, type Encoding, type ReadResult, type SearchFileResult, type SearchOptions, type TerminalInfo } from '@shared/editor'
import {
  BROWSER_IPC,
  type Bookmark,
  type CertProblem,
  type DownloadAction,
  type DownloadItem,
  type HistoryEntry,
  type OpenTabRequest,
  type PermissionRequest,
  type Suggestion,
  type Route,
  type SavedSession,
  type TorStatus
} from '@shared/browser'

/** Subscribes to a main-process event; returns an unsubscribe function. */
function on<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: unknown, value: T): void => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/** Same, for events with two values (an id and its data). */
function on2<A, B>(channel: string, cb: (a: A, b: B) => void): () => void {
  const listener = (_e: unknown, a: A, b: B): void => cb(a, b)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export interface ForwardedKey {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/** The only bridge between the UI and the system. Keep it small and typed. */
const api = {
  getLaunch: (): Promise<LaunchInfo> => ipcRenderer.invoke(IPC.getLaunch),
  getSettings: (): Promise<Settings> => ipcRenderer.invoke(IPC.getSettings),
  setSettings: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke(IPC.setSettings, patch),
  onSettingsChanged: (cb: (s: Settings) => void) => on(IPC.settingsChanged, cb),
  /** New window of this app. */
  /** A new window of this app; Auralis: 'private' for a private window, with a link to open. */
  openWindow: (kind?: 'private', url?: string): void => ipcRenderer.send(IPC.openWindow, kind, url),
  /** Opens another Facet app (or this one), optionally with files. */
  openApp: (id: AppId, files: string[] = []): void => ipcRenderer.send(IPC.openApp, id, files),
  /** Files sent to this window after it opened (e.g. double-clicked while the app was running). */
  onOpenFiles: (cb: (files: string[]) => void) => on(IPC.openFiles, cb),
  setFullScreen: (on: boolean): void => ipcRenderer.send(IPC.setFullScreen, on),
  /** While on, closing the window sends onCloseRequested instead (for unsaved work). */
  setCloseGuard: (on: boolean): void => ipcRenderer.send(IPC.setCloseGuard, on),
  onCloseRequested: (cb: () => void) => on(IPC.closeRequested, cb),
  setTitleBar: (color: string, symbolColor: string): void => ipcRenderer.send(IPC.setTitleBar, { color, symbolColor }),
  windowControl: (action: WindowControl): void => ipcRenderer.send(IPC.windowControl, action),
  /** Key presses made inside a web page that belong to Facet (Ctrl+T, Ctrl+W, ...). */
  onForwardedKey: (cb: (k: ForwardedKey) => void) => on('facet:forwarded-key', cb),

  /** The recent list the Hub shows: apps add what they open; the Hub reads and edits it. */
  recent: {
    add: (path: string): void => ipcRenderer.send(RECENT_IPC.add, path),
    list: (): Promise<RecentEntry[]> => ipcRenderer.invoke(RECENT_IPC.list),
    remove: (app: AppId, path: string): Promise<RecentEntry[]> => ipcRenderer.invoke(RECENT_IPC.remove, app, path),
    clear: (): Promise<RecentEntry[]> => ipcRenderer.invoke(RECENT_IPC.clear)
  },

  hub: {
    hide: (): void => ipcRenderer.send(HUB_IPC.hide),
    openSettings: (): void => ipcRenderer.send(HUB_IPC.openSettings),
    quit: (): void => ipcRenderer.send(HUB_IPC.quit),
    status: (): Promise<HubStatus> => ipcRenderer.invoke(HUB_IPC.status),
    onShown: (cb: () => void) => on(HUB_IPC.shown, cb)
  },

  media: {
    probe: (path: string): Promise<MediaInfo> => ipcRenderer.invoke(MEDIA_IPC.probe, path),
    siblings: (path: string): Promise<string[]> => ipcRenderer.invoke(MEDIA_IPC.siblings, path),
    getResume: (path: string): Promise<ResumeEntry | null> => ipcRenderer.invoke(MEDIA_IPC.getResume, path),
    setResume: (path: string, t: number, d: number): void => ipcRenderer.send(MEDIA_IPC.setResume, path, t, d),
    /** Adds a file to recents (if given) and returns the list. */
    recents: (add?: string): Promise<string[]> => ipcRenderer.invoke(MEDIA_IPC.recents, add)
  },

  fs: {
    /** details: sizes and dates even for big folders (else those come back `partial`, names only). */
    list: (dir: string, details?: boolean): Promise<ListResult> => ipcRenderer.invoke(FS_IPC.list, dir, details),
    /** Fresh entries for some names in a folder (null where a name is gone). */
    entries: (dir: string, names: string[]): Promise<(FileEntry | null)[]> => ipcRenderer.invoke(FS_IPC.entries, dir, names),
    places: (): Promise<Place[]> => ipcRenderer.invoke(FS_IPC.places),
    /** Opens with the default program; resolves to an error message or null. */
    open: (path: string): Promise<string | null> => ipcRenderer.invoke(FS_IPC.open, path),
    trash: (paths: string[]): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.trash, paths),
    /** Shift+Delete: gone for good, skipping what's in use. */
    deleteForever: (paths: string[]): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.deleteForever, paths),
    properties: (path: string): Promise<Properties | null> => ipcRenderer.invoke(FS_IPC.properties, path),
    setAttributes: (path: string, change: { readOnly?: boolean; hidden?: boolean }): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.setAttributes, path, change),
    /** "X - Shortcut.lnk" next to each item, or in dir. */
    shortcut: (paths: string[], dir?: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.shortcut, paths, dir),
    /** A typed address with %variables%, shell: names or ~ expanded; null if it had none. */
    resolve: (input: string): Promise<string | null> => ipcRenderer.invoke(FS_IPC.resolve, input),
    /** Windows' own Format or Properties dialog. */
    shellDialog: (kind: ShellDialog, path: string): void => ipcRenderer.send(FS_IPC.shellDialog, kind, path),
    rename: (path: string, name: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.rename, path, name),
    mkdir: (dir: string, name: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.mkdir, dir, name),
    newFile: (dir: string, name: string, content?: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.newFile, dir, name, content),
    copy: (paths: string[], dest: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.copy, paths, dest),
    move: (paths: string[], dest: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.move, paths, dest),
    stat: (path: string): Promise<FileStat | null> => ipcRenderer.invoke(FS_IPC.stat, path),
    folderSize: (path: string): Promise<{ size: number; items: number }> => ipcRenderer.invoke(FS_IPC.folderSize, path),
    readText: (path: string, max?: number): Promise<{ text: string; truncated: boolean } | null> => ipcRenderer.invoke(FS_IPC.readText, path, max),
    /** slot: which of the window's watchers (Vexa: one per tab); an empty dir stops it. */
    watch: (dir: string, slot = ''): void => ipcRenderer.send(FS_IPC.watch, dir, slot),
    /** names: what changed in the folder, or null when unknown (list it again). */
    onChanged: (cb: (dir: string, names: string[] | null) => void) => on2(FS_IPC.changed, cb),
    pick: (opts: { folders?: boolean; multi?: boolean; filters?: { name: string; extensions: string[] }[] }): Promise<string[]> =>
      ipcRenderer.invoke(FS_IPC.pickFiles, opts),
    startDrag: (paths: string[]): void => ipcRenderer.send(FS_IPC.startDrag, paths),
    copyPath: (paths: string[]): void => ipcRenderer.send(FS_IPC.copyPath, paths),
    exists: (path: string): Promise<boolean> => ipcRenderer.invoke(FS_IPC.exists, path),
    /** Windows' "Open with" dialog for a file. */
    openWith: (path: string): void => ipcRenderer.send(FS_IPC.openWith, path),
    /** Path of a file dropped onto the window. */
    pathForFile: (file: File): string => webUtils.getPathForFile(file)
  },

  /** Facet updates from GitHub Releases (see main/updates.ts). */
  updates: {
    state: (): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.state),
    check: (): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.check),
    download: (): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.download),
    install: (): Promise<void> => ipcRenderer.invoke(UPDATE_IPC.install),
    later: (): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.later),
    skip: (): Promise<UpdateState> => ipcRenderer.invoke(UPDATE_IPC.skip),
    onChanged: (cb: (s: UpdateState) => void) => on(UPDATE_IPC.changed, cb)
  },

  /** Elaris' mail (see shared/mail.ts). Calls answer { ok, value } or { ok: false, error }. */
  mail: {
    accounts: (): Promise<Account[]> => ipcRenderer.invoke(MAIL_IPC.accounts),
    addAccount: (input: AccountInput): Promise<MailResult<Account[]>> => ipcRenderer.invoke(MAIL_IPC.addAccount, input),
    removeAccount: (id: string): Promise<Account[]> => ipcRenderer.invoke(MAIL_IPC.removeAccount, id),
    /** Opens Microsoft's or Google's sign-in in the browser; adds (or renews) that account. */
    signIn: (kind: 'microsoft' | 'google', loginHint?: string): Promise<MailResult<Account[]>> => ipcRenderer.invoke(MAIL_IPC.oauth, kind, loginHint),
    oauthSettings: (): Promise<OAuthSettings> => ipcRenderer.invoke(MAIL_IPC.oauthSettings),
    setOauthSettings: (s: OAuthSettings): Promise<OAuthSettings> => ipcRenderer.invoke(MAIL_IPC.setOauthSettings, s),
    folders: (id: string): Promise<MailResult<Folder[]>> => ipcRenderer.invoke(MAIL_IPC.folders, id),
    /** The next page: loaded messages of the folder are already shown. */
    list: (id: string, folder: string, loaded: number): Promise<MailResult<ListPage>> => ipcRenderer.invoke(MAIL_IPC.list, id, folder, loaded),
    search: (id: string, folder: string, q: string): Promise<MailResult<ListPage>> => ipcRenderer.invoke(MAIL_IPC.search, id, folder, q),
    message: (id: string, folder: string, uid: number): Promise<MailResult<MessageFull>> => ipcRenderer.invoke(MAIL_IPC.message, id, folder, uid),
    flag: (id: string, folder: string, uids: number[], flag: '\\Seen' | '\\Flagged', on: boolean): Promise<MailResult<void>> => ipcRenderer.invoke(MAIL_IPC.flag, id, folder, uids, flag, on),
    /** to: a folder path, or a special use like '\\Archive'. */
    move: (id: string, folder: string, uids: number[], to: string): Promise<MailResult<void>> => ipcRenderer.invoke(MAIL_IPC.move, id, folder, uids, to),
    remove: (id: string, folder: string, uids: number[]): Promise<MailResult<void>> => ipcRenderer.invoke(MAIL_IPC.remove, id, folder, uids),
    /** queued: offline, so it waits in the Outbox. */
    send: (d: Draft): Promise<MailResult<{ queued: boolean }>> => ipcRenderer.invoke(MAIL_IPC.send, d),
    updateAccount: (patch: Partial<Account> & { id: string }): Promise<Account[]> => ipcRenderer.invoke(MAIL_IPC.updateAccount, patch),
    signatures: (): Promise<Signature[]> => ipcRenderer.invoke(MAIL_IPC.signatures),
    saveSignatures: (list: Signature[]): Promise<Signature[]> => ipcRenderer.invoke(MAIL_IPC.saveSignatures, list),
    settings: (): Promise<MailSettings> => ipcRenderer.invoke(MAIL_IPC.settings),
    saveSettings: (s: MailSettings): Promise<MailSettings> => ipcRenderer.invoke(MAIL_IPC.saveSettings, s),
    outbox: (): Promise<OutboxItem[]> => ipcRenderer.invoke(MAIL_IPC.outbox),
    outboxSend: (): Promise<MailResult<void>> => ipcRenderer.invoke(MAIL_IPC.outboxSend),
    outboxRemove: (id: string): Promise<OutboxItem[]> => ipcRenderer.invoke(MAIL_IPC.outboxRemove, id),
    onOutbox: (cb: (list: OutboxItem[]) => void) => on(MAIL_IPC.outboxChanged, cb),
    onStatus: (cb: (s: MailStatus) => void) => on(MAIL_IPC.status, cb),
    /** The network came back (from the window's online event). */
    online: (): void => ipcRenderer.send(MAIL_IPC.online),
    saveAttachment: (id: string, folder: string, uid: number, index: number): Promise<MailResult<string>> => ipcRenderer.invoke(MAIL_IPC.saveAttachment, id, folder, uid, index),
    openAttachment: (id: string, folder: string, uid: number, index: number): Promise<MailResult<void>> => ipcRenderer.invoke(MAIL_IPC.openAttachment, id, folder, uid, index),
    onChanged: (cb: (c: { accountId: string; folder: string; flagsOnly?: boolean }) => void) => on(MAIL_IPC.changed, cb)
  },

  /** Sonora's library and playlists (see shared/music.ts). */
  music: {
    library: (): Promise<LibraryState> => ipcRenderer.invoke(MUSIC_IPC.library),
    onChanged: (cb: (s: LibraryState) => void) => on(MUSIC_IPC.changed, cb),
    rescan: (): void => ipcRenderer.send(MUSIC_IPC.rescan),
    addFolder: (): Promise<LibraryState> => ipcRenderer.invoke(MUSIC_IPC.addFolder),
    removeFolder: (dir: string): Promise<LibraryState> => ipcRenderer.invoke(MUSIC_IPC.removeFolder, dir),
    /** Tags for files opened from Windows (from the library if they're in it). */
    read: (paths: string[]): Promise<Track[]> => ipcRenderer.invoke(MUSIC_IPC.read, paths),
    playlists: (): Promise<Playlist[]> => ipcRenderer.invoke(MUSIC_IPC.playlists),
    savePlaylist: (p: Partial<Playlist> & { name: string; paths: string[] }): Promise<Playlist[]> => ipcRenderer.invoke(MUSIC_IPC.savePlaylist, p),
    deletePlaylist: (id: string): Promise<Playlist[]> => ipcRenderer.invoke(MUSIC_IPC.deletePlaylist, id),
    mini: (on: boolean): void => ipcRenderer.send(MUSIC_IPC.mini, on)
  },

  /** Vexa's Network page (see shared/network.ts). */
  /** Vexa's tools: clashes, undo, Recycle Bin, disk usage, duplicates, sizes, checksums, icons. */
  vexa: {
    clashes: (paths: string[], dest: string, move: boolean): Promise<Clash[]> => ipcRenderer.invoke(VEXA_IPC.clashes, paths, dest, move),
    transfer: (paths: string[], dest: string, move: boolean, choices: Record<string, ClashChoice>): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.transfer, paths, dest, move, choices),
    moveBack: (pairs: [string, string][]): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.moveBack, pairs),
    recycleList: (): Promise<RecycledItem[]> => ipcRenderer.invoke(VEXA_IPC.recycleList),
    recycleRestore: (ids: string[]): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.recycleRestore, ids),
    recycleRemove: (ids: string[]): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.recycleRemove, ids),
    recycleEmpty: (): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.recycleEmpty),
    untrash: (paths: string[]): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.untrash, paths),
    usage: (root: string): Promise<UsageNode | { error: string }> => ipcRenderer.invoke(VEXA_IPC.usage, root),
    duplicates: (root: string): Promise<DuplicateResult | { error: string }> => ipcRenderer.invoke(VEXA_IPC.duplicates, root),
    cancelScan: (): void => ipcRenderer.send(VEXA_IPC.cancelScan),
    onScanProgress: (cb: (p: UsageProgress) => void): (() => void) => {
      const h = (_e: unknown, p: UsageProgress): void => cb(p)
      ipcRenderer.on(VEXA_IPC.scanProgress, h)
      return () => ipcRenderer.removeListener(VEXA_IPC.scanProgress, h)
    },
    folderSizes: (paths: string[]): Promise<Record<string, number | null>> => ipcRenderer.invoke(VEXA_IPC.folderSizes, paths),
    checksum: (path: string, algo: HashAlgorithm): Promise<string | null> => ipcRenderer.invoke(VEXA_IPC.checksum, path, algo),
    icons: (items: { path: string; isDir: boolean }[]): Promise<Record<string, string | null>> => ipcRenderer.invoke(VEXA_IPC.icons, items),
    /** A folder's or shortcut's own icon ("C:\x.dll,3", "" for the usual one); kind null: can't be changed. */
    iconInfo: (path: string): Promise<{ kind: 'folder' | 'shortcut' | null; current: string }> => ipcRenderer.invoke(VEXA_IPC.iconInfo, path),
    iconsInFile: (file: string): Promise<(string | null)[]> => ipcRenderer.invoke(VEXA_IPC.iconsInFile, file),
    /** "file,index", or null to go back to the usual icon. */
    setIcon: (path: string, location: string | null): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.setIcon, path, location),
    /** The first bytes of a file (for the byte view of files with no other preview). */
    readBytes: (path: string, max?: number): Promise<Uint8Array | null> => ipcRenderer.invoke(VEXA_IPC.readBytes, path, max),
    /** Files opened lately, newest first (Windows' Recent list). */
    recentFiles: (max?: number): Promise<{ path: string; name: string; when: number }[]> => ipcRenderer.invoke(VEXA_IPC.recentFiles, max),
    /** Everything in two folders, matched by path, with which side is newer. */
    compare: (left: string, right: string): Promise<CompareResult> => ipcRenderer.invoke(VEXA_IPC.compare, left, right),
    /** Git state of a folder, or null when it isn't in a repository (or git isn't installed). */
    git: (dir: string): Promise<GitStatus | null> => ipcRenderer.invoke(VEXA_IPC.git, dir),
    /** Opens a terminal window in a folder. */
    terminal: (dir: string): Promise<OpResult> => ipcRenderer.invoke(VEXA_IPC.terminal, dir),
    /** Whether folders and drives open in Vexa (and whether that can be changed here). */
    defaultFolders: (): Promise<{ on: boolean; available: boolean }> => ipcRenderer.invoke(VEXA_IPC.defaultFolders),
    setDefaultFolders: (on: boolean): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke(VEXA_IPC.setDefaultFolders, on)
  },
  network: {
    /** search: also ask Windows for computers on the network (slow: the answer comes later in onChanged). */
    info: (search?: boolean): Promise<NetworkInfo> => ipcRenderer.invoke(NET_IPC.info, search),
    onChanged: (cb: (info: NetworkInfo) => void) => on(NET_IPC.changed, cb),
    map: (letter: string, remote: string, opts: MapOptions): Promise<OpResult> => ipcRenderer.invoke(NET_IPC.map, letter, remote, opts),
    disconnect: (letter: string): Promise<OpResult> => ipcRenderer.invoke(NET_IPC.disconnect, letter),
    freeLetters: (): Promise<string[]> => ipcRenderer.invoke(NET_IPC.freeLetters),
    /** Adds \\computer or \\computer\folder to the Network page. */
    save: (path: string): Promise<OpResult> => ipcRenderer.invoke(NET_IPC.save, path),
    forget: (path: string): Promise<void> => ipcRenderer.invoke(NET_IPC.forget, path)
  },

  /** Copy, move, delete and archive jobs started by this window, with progress (see shared/jobs.ts). */
  jobs: {
    onUpdate: (cb: (j: JobInfo) => void) => on(JOBS_IPC.update, cb),
    pause: (id: number): void => ipcRenderer.send(JOBS_IPC.pause, id),
    resume: (id: number): void => ipcRenderer.send(JOBS_IPC.resume, id),
    cancel: (id: number): void => ipcRenderer.send(JOBS_IPC.cancel, id)
  },

  /** Vexa's name search under folders (see shared/search.ts). One search per slot (tab): a new one replaces it. */
  /** Word, Excel, PowerPoint and OpenDocument text previews (see main/office.ts). sheet: which sheet of a workbook. */
  office: {
    preview: (path: string, sheet = 0): Promise<OfficePreview> => ipcRenderer.invoke(OFFICE_IPC.preview, path, sheet)
  },

  /** Vexa's search inside files (text, code and Office files under a folder). One search per slot (tab). */
  content: {
    start: (req: ContentRequest): void => ipcRenderer.send(OFFICE_IPC.contentStart, req),
    cancel: (slot = ''): void => ipcRenderer.send(OFFICE_IPC.contentCancel, slot),
    onEvent: (cb: (e: ContentEvent) => void) => on(OFFICE_IPC.contentEvent, cb)
  },

  search: {
    start: (req: SearchRequest): void => ipcRenderer.send(SEARCH_IPC.start, req),
    cancel: (slot = ''): void => ipcRenderer.send(SEARCH_IPC.cancel, slot),
    /** Loads the saved indexes for these folders, so the first search is instant. */
    warm: (roots: string[]): void => ipcRenderer.send(SEARCH_IPC.warm, roots),
    onEvent: (cb: (e: SearchEvent) => void) => on(SEARCH_IPC.event, cb)
  },
  /** Archives. Paths inside one look like "D:\x.zip\folder\file.txt". */
  archive: {
    /** Copies items out of one archive into a folder. */
    extract: (items: string[], dest: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.extract, items, dest),
    /** Extracts everything into a new folder named after the archive (next to it, or in dest). */
    extractAll: (archive: string, dest?: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.extractAll, archive, dest),
    /** Extracts one file to a temporary folder; paths[0] is where it is. */
    open: (item: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.open, item),
    /** Makes a new archive of files and folders; paths[0] is the archive (its first part, if split). */
    create: (paths: string[], opts: CreateOptions): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.create, paths, opts),
    /** Adds files (from disk or another archive) into a folder inside a ZIP, 7z, TAR or WIM. */
    add: (paths: string[], dest: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.add, paths, dest),
    /** Deletes items from an archive (permanently: archives have no Recycle Bin). */
    remove: (items: string[]): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.remove, items),
    rename: (item: string, name: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.rename, item, name),
    mkdir: (dir: string, name: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.mkdir, dir, name),
    /** Checks the archive for damage. */
    test: (archive: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.test, archive),
    /** Gives the password for a protected archive (kept until Facet closes); fails if it's wrong. */
    unlock: (archive: string, password: string): Promise<OpResult> => ipcRenderer.invoke(ARCHIVE_IPC.unlock, archive, password),
    cancel: (): void => ipcRenderer.send(ARCHIVE_IPC.cancel),
    /** Programs Vexa can use for archives: winrar = RAR can be created. */
    tools: (): Promise<{ winrar: boolean }> => ipcRenderer.invoke(ARCHIVE_IPC.tools),
    onProgress: (cb: (p: ArchiveProgress) => void) => on(ARCHIVE_IPC.progress, cb)
  },

  editor: {
    read: (path: string): Promise<ReadResult> => ipcRenderer.invoke(EDITOR_IPC.read, path),
    write: (path: string, text: string, encoding: Encoding): Promise<{ ok: true; mtime: number } | { ok: false; error: string }> =>
      ipcRenderer.invoke(EDITOR_IPC.write, path, text, encoding),
    saveDialog: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke(EDITOR_IPC.saveDialog, defaultPath),
    listFiles: (root: string): Promise<string[]> => ipcRenderer.invoke(EDITOR_IPC.listFiles, root),
    search: (id: string, root: string, opts: SearchOptions): void => ipcRenderer.send(EDITOR_IPC.search, id, root, opts),
    cancelSearch: (id: string): void => ipcRenderer.send(EDITOR_IPC.searchCancel, id),
    onSearchResult: (cb: (id: string, results: SearchFileResult[]) => void) => on2(EDITOR_IPC.searchResult, cb),
    onSearchDone: (cb: (id: string, summary: { files: number; matches: number; truncated: boolean; error?: string }) => void) => on2(EDITOR_IPC.searchDone, cb),
    /** Watches a workspace folder (one per window); "" stops. */
    watch: (root: string): void => ipcRenderer.send(EDITOR_IPC.watch, root),
    onChanged: (cb: (paths: string[]) => void) => on(EDITOR_IPC.changed, cb),
    recents: (add?: { folder?: string; file?: string }): Promise<{ folders: string[]; files: string[] }> => ipcRenderer.invoke(EDITOR_IPC.recents, add),
    term: {
      create: (cwd: string, cols: number, rows: number): Promise<TerminalInfo | { error: string }> => ipcRenderer.invoke(EDITOR_IPC.termCreate, cwd, cols, rows),
      input: (id: number, data: string): void => ipcRenderer.send(EDITOR_IPC.termInput, id, data),
      resize: (id: number, cols: number, rows: number): void => ipcRenderer.send(EDITOR_IPC.termResize, id, cols, rows),
      kill: (id: number): void => ipcRenderer.send(EDITOR_IPC.termKill, id),
      onData: (cb: (id: number, data: string) => void) => on2(EDITOR_IPC.termData, cb),
      onExit: (cb: (id: number, code: number) => void) => on2(EDITOR_IPC.termExit, cb)
    }
  },

  browser: {
    addVisit: (v: { url: string; title: string; favicon?: string }): void => ipcRenderer.send(BROWSER_IPC.addVisit, v),
    suggest: (query: string): Promise<Suggestion[]> => ipcRenderer.invoke(BROWSER_IPC.suggest, query),
    topSites: (): Promise<HistoryEntry[]> => ipcRenderer.invoke(BROWSER_IPC.topSites),
    bookmarks: (): Promise<Bookmark[]> => ipcRenderer.invoke(BROWSER_IPC.bookmarks),
    toggleBookmark: (v: { url: string; title: string; favicon?: string }): Promise<boolean> =>
      ipcRenderer.invoke(BROWSER_IPC.toggleBookmark, v),
    onBookmarksChanged: (cb: (list: Bookmark[]) => void) => on(BROWSER_IPC.bookmarksChanged, cb),
    /** route: the tab's session, so the icon comes the same way as the page (Tor, the proxy...). */
    favicon: (url: string, route: Route): Promise<string | null> => ipcRenderer.invoke(BROWSER_IPC.favicon, url, route),
    clearData: (): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.clearData),
    /** The certificate a tab was refused for this address, for the warning page. */
    certProblem: (wcId: number, url: string): Promise<CertProblem | null> => ipcRenderer.invoke(BROWSER_IPC.certProblem, wcId, url),
    /** Accept the risk: trust that exact certificate for its site from now on. */
    certAccept: (wcId: number, url: string): Promise<boolean> => ipcRenderer.invoke(BROWSER_IPC.certAccept, wcId, url),
    /** Whether this tab's site is trusted only because its certificate was accepted (for the address bar). */
    certAccepted: (wcId: number, url: string): Promise<'none' | 'accepted' | 'changed'> => ipcRenderer.invoke(BROWSER_IPC.certAccepted, wcId, url),
    history: (query: string, limit = 300): Promise<HistoryEntry[]> => ipcRenderer.invoke(BROWSER_IPC.history, query, limit),
    removeHistory: (url: string): void => ipcRenderer.send(BROWSER_IPC.historyRemove, url),
    clearHistory: (): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.historyClear),
    takeSession: (): Promise<SavedSession | null> => ipcRenderer.invoke(BROWSER_IPC.sessionTake),
    saveSession: (s: SavedSession): void => ipcRenderer.send(BROWSER_IPC.sessionSave, s),
    proxyCheck: (url: string): Promise<string> => ipcRenderer.invoke(BROWSER_IPC.proxyCheck, url),
    proxyCheckPrivate: (url: string): Promise<string> => ipcRenderer.invoke(BROWSER_IPC.proxyCheckPrivate, url),
    torStatus: (): Promise<TorStatus> => ipcRenderer.invoke(BROWSER_IPC.torStatus),
    torNewCircuits: (): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.torNewCircuits),
    /** This window chose Tor: start it if it isn't running. */
    useTor: (): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.useTor),
    onTorStatus: (cb: (s: TorStatus) => void) => on(BROWSER_IPC.torChanged, cb),
    downloads: (): Promise<DownloadItem[]> => ipcRenderer.invoke(BROWSER_IPC.downloads),
    downloadAction: (id: string, action: DownloadAction): void => ipcRenderer.send(BROWSER_IPC.downloadAction, id, action),
    onDownloadUpdated: (cb: (d: DownloadItem | (Omit<DownloadItem, 'state'> & { state: 'removed' })) => void) =>
      on(BROWSER_IPC.downloadUpdated, cb),
    onOpenTab: (cb: (req: OpenTabRequest) => void) => on(BROWSER_IPC.openTab, cb),
    onBlockedCount: (cb: (v: { webContentsId: number; count: number }) => void) => on(BROWSER_IPC.blockedCount, cb),
    onPermissionRequest: (cb: (req: PermissionRequest) => void) => on(BROWSER_IPC.permissionRequest, cb),
    answerPermission: (id: number, allowed: boolean): void => ipcRenderer.send(BROWSER_IPC.answerPermission, id, allowed),
    adblockReady: (): Promise<boolean> => ipcRenderer.invoke(BROWSER_IPC.adblockStatus)
  }
}

export type FacetApi = typeof api

contextBridge.exposeInMainWorld('facet', api)
