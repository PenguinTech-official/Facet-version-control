import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type AppId, type LaunchInfo, type Settings, type WindowControl } from '@shared/types'
import { FS_IPC, type FileStat, type ListResult, type OpResult } from '@shared/fs'
import { ARCHIVE_IPC, type ArchiveProgress, type CreateOptions } from '@shared/archive'
import { UPDATE_IPC, type UpdateState } from '@shared/updates'
import { HUB_IPC, RECENT_IPC, type HubStatus, type RecentEntry } from '@shared/recent'
import { MUSIC_IPC, type LibraryState, type Playlist, type Track } from '@shared/music'
import { MAIL_IPC, type Account, type AccountInput, type Draft, type Folder, type ListPage, type MailSettings, type MailStatus, type MessageFull, type OAuthSettings, type OutboxItem, type Signature } from '@shared/mail'

type MailResult<T> = { ok: true; value: T } | { ok: false; error: string }
import { MEDIA_IPC, type MediaInfo, type ResumeEntry } from '@shared/media'
import { EDITOR_IPC, type Encoding, type ReadResult, type SearchFileResult, type SearchOptions, type TerminalInfo } from '@shared/editor'
import { GIT_IPC, type GitAction, type GitBranch, type GitDiff, type GitResult, type GitStatus } from '@shared/git'
import {
  BROWSER_IPC,
  type IeCommand,
  type IeEvent,
  type IePlace,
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
  type ProxyTest,
  type TorStatus,
  type ExtensionInfo,
  type ImportResult,
  type ImportSource,
  type PageTool,
  type PageProblem,
  type Swipe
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
    /** A folder's items; an archive (or a folder inside one) is listed from the archive. */
    list: (dir: string, _details?: boolean): Promise<ListResult> => ipcRenderer.invoke(FS_IPC.list, dir),
    /** Opens with the default program; resolves to an error message or null. */
    open: (path: string): Promise<string | null> => ipcRenderer.invoke(FS_IPC.open, path),
    /** Opens Explorer on the item's folder, with the item selected. */
    showInFolder: (path: string): void => ipcRenderer.send(FS_IPC.showInFolder, path),
    trash: (paths: string[]): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.trash, paths),
    /** Shift+Delete: gone for good, skipping what's in use. */
    deleteForever: (paths: string[]): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.deleteForever, paths),
    rename: (path: string, name: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.rename, path, name),
    mkdir: (dir: string, name: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.mkdir, dir, name),
    newFile: (dir: string, name: string, content?: string): Promise<OpResult> => ipcRenderer.invoke(FS_IPC.newFile, dir, name, content),
    stat: (path: string): Promise<FileStat | null> => ipcRenderer.invoke(FS_IPC.stat, path),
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
    /** Programs Zyvera can use for archives: winrar = RAR can be created. */
    tools: (): Promise<{ winrar: boolean }> => ipcRenderer.invoke(ARCHIVE_IPC.tools),
    onProgress: (cb: (p: ArchiveProgress) => void) => on(ARCHIVE_IPC.progress, cb)
  },

  editor: {
    read: (path: string): Promise<ReadResult> => ipcRenderer.invoke(EDITOR_IPC.read, path),
    write: (path: string, text: string, encoding: Encoding): Promise<{ ok: true; mtime: number; encoding?: Encoding } | { ok: false; error: string }> =>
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

  git: {
    status: (root: string): Promise<GitStatus> => ipcRenderer.invoke(GIT_IPC.status, root),
    act: (root: string, action: GitAction): Promise<GitResult> => ipcRenderer.invoke(GIT_IPC.act, root, action),
    branches: (root: string): Promise<GitBranch[]> => ipcRenderer.invoke(GIT_IPC.branches, root),
    diff: (root: string, path: string, staged: boolean, from?: string): Promise<GitDiff> => ipcRenderer.invoke(GIT_IPC.diff, root, path, staged, from),
    onChanged: (cb: () => void) => on(GIT_IPC.changed, cb)
  },

  browser: {
    addVisit: (v: { url: string; title: string; favicon?: string }): void => ipcRenderer.send(BROWSER_IPC.addVisit, v),
    suggest: (query: string): Promise<Suggestion[]> => ipcRenderer.invoke(BROWSER_IPC.suggest, query),
    /** Shows a tab in Internet Explorer mode; '' or why it can't. */
    ieOpen: (tab: string, url: string, route: Route, at: IePlace): Promise<string> => ipcRenderer.invoke(BROWSER_IPC.ieOpen, tab, url, route, at),
    ieCommand: (tab: string, c: IeCommand): void => ipcRenderer.send(BROWSER_IPC.ieCommand, tab, c),
    onIeEvent: (cb: (tab: string, e: IeEvent) => void): (() => void) => {
      const f = (_e: unknown, tab: string, e: IeEvent): void => cb(tab, e)
      ipcRenderer.on(BROWSER_IPC.ieEvent, f)
      return () => void ipcRenderer.off(BROWSER_IPC.ieEvent, f)
    },
    onSignInNote: (cb: (v: { webContentsId: number; ok: boolean; name: string }) => void) => on(BROWSER_IPC.signInNote, cb),
    /** The search engine's suggestions; empty when they're off or the tab is private or on Tor. */
    searchSuggest: (query: string, route: Route): Promise<string[]> => ipcRenderer.invoke(BROWSER_IPC.searchSuggest, query, route),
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
    /** Tries the proxy this address would use (in this tab's session). */
    proxyTest: (url: string, route: Route): Promise<ProxyTest> => ipcRenderer.invoke(BROWSER_IPC.proxyTest, url, route),
    /** The user name saved for the proxy in Settings (never the password). */
    proxyLogin: (): Promise<string | null> => ipcRenderer.invoke(BROWSER_IPC.proxyLogin),
    onProxyRefused: (cb: (v: { webContentsId: number; url: string }) => void) => on(BROWSER_IPC.proxyRefused, cb),
    setProxyLogin: (login: { user: string; pass: string } | null): Promise<boolean> => ipcRenderer.invoke(BROWSER_IPC.setProxyLogin, login),
    torStatus: (): Promise<TorStatus> => ipcRenderer.invoke(BROWSER_IPC.torStatus),
    torNewCircuits: (): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.torNewCircuits),
    /** This window switched to Tor (it starts if it isn't running) or away from it. */
    useTor: (on: boolean): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.useTor, on),
    onTorStatus: (cb: (s: TorStatus) => void) => on(BROWSER_IPC.torChanged, cb),
    downloads: (): Promise<DownloadItem[]> => ipcRenderer.invoke(BROWSER_IPC.downloads),
    downloadAction: (id: string, action: DownloadAction): void => ipcRenderer.send(BROWSER_IPC.downloadAction, id, action),
    onDownloadUpdated: (cb: (d: DownloadItem | (Omit<DownloadItem, 'state'> & { state: 'removed' })) => void) =>
      on(BROWSER_IPC.downloadUpdated, cb),
    onOpenTab: (cb: (req: OpenTabRequest) => void) => on(BROWSER_IPC.openTab, cb),
    onBlockedCount: (cb: (v: { webContentsId: number; count: number }) => void) => on(BROWSER_IPC.blockedCount, cb),
    onPermissionRequest: (cb: (req: PermissionRequest) => void) => on(BROWSER_IPC.permissionRequest, cb),
    answerPermission: (id: number, allowed: boolean): void => ipcRenderer.send(BROWSER_IPC.answerPermission, id, allowed),
    adblockReady: (): Promise<boolean> => ipcRenderer.invoke(BROWSER_IPC.adblockStatus),
    extensions: (): Promise<ExtensionInfo[]> => ipcRenderer.invoke(BROWSER_IPC.extensions),
    onExtensionsChanged: (cb: () => void) => on(BROWSER_IPC.extensionsChanged, cb),
    /** '' when it was added (or the user cancelled), otherwise why not. */
    extensionAdd: (what: 'bitwarden' | 'file' | 'folder' | `store:${string}`): Promise<string> => ipcRenderer.invoke(BROWSER_IPC.extensionAdd, what),
    extensionEnable: (key: string, on: boolean): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.extensionEnable, key, on),
    extensionRemove: (key: string): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.extensionRemove, key),
    extensionPin: (key: string, on: boolean): Promise<void> => ipcRenderer.invoke(BROWSER_IPC.extensionPin, key, on),
    /** Opens an extension's pop-up above its button. */
    extensionClick: (id: string, at: { x: number; y: number; width: number }): void => ipcRenderer.send(BROWSER_IPC.extensionClick, id, at),
    onSwipe: (cb: (v: Swipe) => void) => on(BROWSER_IPC.swipe, cb),
    onZoomStep: (cb: (v: { webContentsId: number; dir?: 1 | -1; pinch?: number }) => void) => on(BROWSER_IPC.zoomStep, cb),
    onExtensionTab: (cb: (v: { webContentsId: number; action: 'close' }) => void) => on(BROWSER_IPC.extensionTab, cb),
    activePage: (wcId: number | null): void => ipcRenderer.send(BROWSER_IPC.activePage, wcId),
    /** '' when it worked, otherwise why not. */
    pageTool: (wcId: number, tool: PageTool): Promise<string> => ipcRenderer.invoke(BROWSER_IPC.pageTool, wcId, tool),
    /** Looks into why a page didn't open. */
    pageProblem: (wcId: number, url: string, code: number): Promise<PageProblem> => ipcRenderer.invoke(BROWSER_IPC.pageProblem, wcId, url, code),
    importSources: (): Promise<ImportSource[]> => ipcRenderer.invoke(BROWSER_IPC.importSources),
    importRun: (id: string): Promise<ImportResult> => ipcRenderer.invoke(BROWSER_IPC.importRun, id)
  }
}

export type FacetApi = typeof api

contextBridge.exposeInMainWorld('facet', api)
