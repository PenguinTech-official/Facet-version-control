# Facet: project plan and status

Last updated: 13 December 2026 · Version 0.2.0 · Phases 1–4 done, Phase 5 in progress; version 0.2.0 added progress, menus, RAR through WinRAR, network folders and five new apps (Zyvera, Lumora, Docura, Sonora, Elaris)

This file is the full plan: the goal, decisions already made, what is built, how it is built,
how to set it up on a new PC, and what comes next. `README.md` covers using the apps
(features and shortcuts).

---

## 1. The goal

> A multi-app that works as a browser, video player and code editor; supports almost every file type
> (video, audio, text...); a browser with an explorer mode, adblocker and VPN if possible. Feature rich,
> but each part usable as its own app. The best possible performance and efficiency, modern, with a name and a logo.

Added later:
- Each app is **separate** (its own window, icon and taskbar entry), but **one installer** installs them all.
- **DRM** support (Widevine) in the browser.
- A **file explorer** app.
- New names (Phase 4): Auralis, Veyra, Vexa, Devora.
- Version 0.2.0: Zyvera (archives), Lumora (images) and Docura (PDF) as their own apps that also work inside Vexa;
  Sonora (music) and Elaris (email); a progress panel, themed menus and dropdowns, network folders.

## 2. Decisions made

| Decision | Choice | Why |
|---|---|---|
| Engine | **Electron** (not C++/Qt/CEF) | One codebase for four apps, Chromium for the browser, fast to build. C++ was skipped as too slow to develop. |
| Electron build | **castlabs Electron** (`v45.5.0+wvcus`) | The normal Electron has no Widevine DRM; castlabs adds it. |
| Privacy | Chromium engine, hardened | Chromium is safe and compatible. Privacy comes from our settings: private sessions, adblock, no tracking parameters, GPC/DNT, secure DNS, WebRTC leak protection. |
| Separate apps | One executable, `--app=<id>` | Smaller install (about 170 MB total instead of 4 × 150 MB). Each app still gets its own window, data folder, single-instance lock and taskbar identity (AUMID). |
| Names | Facet Auralis (browser), Facet Veyra (video player), Facet Vexa (file manager), Facet Devora (code editor); 0.2.0: Facet Zyvera (archives), Facet Lumora (images), Facet Docura (PDF), Facet Sonora (music), Facet Elaris (email) | User's choice. |
| Internal ids | `browser`, `player`, `files`, `editor`, `archiver`, `images`, `pdf`, `music`, `mail` (never change) | Data folders, settings and taskbar ids depend on them; renaming the display names doesn't lose data. |
| Zyvera, Lumora, Docura | Vexa's own archive view, image viewer and PDF viewer in a window of their own | One code path for both: a fix in Vexa's viewer fixes the app too. Vexa keeps opening files inside itself, with an "Open in …" button (user's choice A). |
| Progress | Copy/move/delete as **jobs** in the main process (`jobs.ts`, `transfer.ts`) | Byte progress, speed, time left, pause and cancel. Big files are copied in 8 MB pieces, reading the next while writing the last: as fast as Windows' CopyFileEx in tests, but it can stop. |
| Menus and dropdowns | Drawn by Facet (`components/Menu.tsx`, `Select.tsx`) | Native `<select>` lists and Windows menus ignore the theme. |
| Network | Windows' own tools: `net use`, `net view`, the shell's Network folder | No SMB library needed; works with whatever Windows can reach. Discovery takes ~30 s, so it runs in the background. |
| Music library | **FFprobe** for tags (already bundled), cached in `library.json` | No new dependency; only new or changed files are read again. |
| Email | **imapflow**, **nodemailer**, **mailparser** (user approved, 13 Dec 2026) | Mature IMAP/SMTP/MIME code; writing these from scratch would be large and fragile. |
| Email sign-in | Passwords and app passwords; **OAuth with PKCE** through the system browser and a loopback address for Microsoft and Google | Outlook/Microsoft 365 no longer allow passwords. The user registers the app IDs (Elaris' sign-in settings explain how). Secrets are encrypted with Windows (`safeStorage`). STARTTLS is required, never skipped. |
| Video | Chromium playback + **FFmpeg** fallback | Chromium plays MP4/WebM; FFmpeg remuxes or transcodes everything else on the fly. |
| Code editor | **Monaco** (VS Code's editor) + **xterm.js** + **node-pty** | Same editor quality as VS Code; a real terminal through Windows ConPTY. |
| Adblocker | **Ghostery** adblocker engine | Fast, maintained, uses EasyList/uBlock-style lists. |
| PDF in Vexa | **Chromium's built-in PDF viewer** in an iframe (not pdf.js) | Already in Electron: pages, thumbnails, zoom, find, rotate, print, no new dependency. Needs `plugins: true` on Vexa's window and `frame-src facet-media:` in the page CSP. |
| Archives | **7-Zip 24.09 as WebAssembly** (`7z-wasm`) in an Electron utility process | The only option that reads every format in the plan, RAR included. `7zip-bin` (7za.exe) can't read RAR or ISO, and Windows 10's `tar.exe` has no LZMA/xz/bz2. No extra .exe for antivirus to scan. About 60 MB/s when extracting, slower than native 7-Zip but fine. |
| Creating RAR | **Through WinRAR's `Rar.exe`**, only when WinRAR is installed (0.2.0, option A: no RAR card otherwise) | RAR is a closed format: only WinRAR may create it. Facet finds it through WinRAR's registry entries or Program Files and runs it with progress and cancel. Tested with a stand-in Rar.exe; WinRAR itself isn't on this PC. |
| Search in Vexa | **Own name index** in a utility process (not Windows Search) | Windows Search only covers indexed folders and its query API is slow from Node. Reading folders with `readdir` only (no stat per file) and keeping names in flat arrays makes a search over 560,000 names take 30–90 ms. |
| VPN | Not built yet (Phase 6) | A real VPN needs a server or provider. Proxy/Tor are possible without one. |

## 3. What is built

### Phase 1: shell ✅
- Frameless window with its own title bar, light/dark/system theme, accent colours.
- Command palette (Ctrl+K), settings overlay (Ctrl+,), keyboard shortcut system.
- Settings stored in `%APPDATA%\Facet\settings.json`, shared by all apps.

### Phase 2: browser (Facet Auralis) ✅
- Tabs, omnibox with search suggestions, start page, history, bookmarks, downloads.
- **Private tabs**: in-memory session, wiped when the last private tab closes.
- **Adblocker** (Ghostery, full lists, refreshed every 3 days, per-site toggle).
- Strips tracking parameters, sends Global Privacy Control and DNT, secure DNS, WebRTC IP-leak protection.
- Permission prompts for camera, microphone, location and notifications.
- **Widevine DRM** works (`requestMediaKeySystemAccess('com.widevine.alpha')` succeeds).

### Phase 3: separate apps, installer, player, file manager ✅
- **One installer** (NSIS) installs four Start-menu and desktop shortcuts, each with its own taskbar identity.
- Windows integration: "Open with" for video, audio, HTML and text; Default-apps entries; Auralis registered as a browser;
  "Open in Facet Vexa" on folders and drives. Upgrades remove old shortcut names.
- **Facet Veyra** (video player): direct, remux, audio-only conversion or full transcode, picked by ffprobe;
  subtitles (SRT, VTT, ASS, embedded); playlist from the folder; resume position; audio visualizer; recents.
- **Facet Vexa** (file manager): places and drives with usage meters, list and grid views, Windows thumbnails,
  preview pane, copy/cut/paste, rename, Recycle Bin, drag and drop, path bar, filter.
- Per-app icons (`resources/icons/*.svg`, rendered to PNG/ICO by `npm run icons`).

### Phase 4: code editor (Facet Devora) and renaming ✅
- Renamed all apps (display names only, see the decisions above).
- **Facet Devora**: Monaco editor with TypeScript/JavaScript/JSON/CSS/HTML checking and 80+ highlighted languages;
  file tree (new, rename, delete to Recycle Bin, drag out); search in all files (regex, case, whole word, globs);
  go to file (Ctrl+P); multiple terminals (PowerShell 7, Windows PowerShell or a custom shell);
  Markdown preview (sanitized, local images); keeps each file's encoding and line endings; reloads files changed
  on disk and handles conflicts; asks before closing with unsaved changes; autosave option.
- Vexa opens code and text in Devora. `.ts`/`.mts` files are checked by content: video → Veyra, TypeScript → Devora.
- The installer was built and **installed on the old PC**; all four apps started from their shortcuts.

### Phase 5, step 1: archives in Vexa ✅ (13 Dec 2026)
- ZIP, 7z, RAR, TAR, .tar.gz/.tgz/.tar.bz2/.tar.xz/.tar.zst, GZ, BZ2, XZ, ISO, CAB, JAR, WIM open like folders
  (double-click). The path bar, Back/Up and the filter work inside them. `.tar.gz` shows the files in the .tar directly.
- **Read-only inside archives**: open, preview (images, video, audio, text up to 64 MB), Copy then Paste in a folder
  to extract, "Extract to…", "Extract all". New folder, rename, delete, paste-in and drop-in are blocked with a message.
- Outside: "Extract to “name”" (a new folder next to the archive), "Extract to…", and **Compress to ZIP**
  (toolbar and right-click; the new ZIP is selected for renaming, like Explorer).
- Progress and **Cancel** in the status bar. Files over 4 GB tested (4.5 GB in a ZIP, byte-exact).
- Clear errors: not an archive or damaged, password-protected, disk full, permission.
- Files opened from an archive are temporary copies in `%TEMP%\Facet\archives` (removed after a day), so edits to them
  don't go back into the archive.
- Fixed on the way: Vexa added a window listener every time you changed folder (Electron's MaxListeners warning).

### Phase 5, step 2: PDF viewer in Vexa ✅ (13 Dec 2026)
- Double-click a PDF: it opens over the file list in Chromium's PDF viewer, with a bar for Back, **Open in Auralis**
  and Default app. Esc, Backspace or Alt+← go back, also after clicking into the PDF (the main process forwards those keys).
- The preview pane shows the pages (no toolbar), scrollable. PDFs inside archives work too (extracted copy).
- PDFs have their own type ("PDF document", red icon) and Windows thumbnails in icons view.
- Web links in a PDF open in Auralis. The PDF viewer sends links to the whole page; Vexa's `will-navigate` guard
  blocks that and hands web links to Auralis. Frames inside Vexa can't navigate anywhere else (`will-frame-navigate`).
- Fixed: Auralis built broken `file://` addresses for names with `#`, `%` or `?` (now `fileUrl()` in `browser/setup.ts`).

### Phase 5, step 3: archive manager ✅ (13 Dec 2026)
- **Fixed "You don't have permission to write here"** when compressing. Windows sets the ReadOnly attribute on
  folders like Desktop, Documents and Downloads (it only means "customised folder"); Node reports them as mode 444
  and 7-Zip's WASM file system then refused to write. `FS.ignorePermissions = true` in `archiveWorker.ts`
  (Windows still enforces its real permissions, so C:\Windows still says no).
- **Add to archive dialog** (`ArchiveDialogs.tsx`): name, folder, format, level (store to ultra), split into parts
  (25 MB to 4.7 GB or custom), password with "hide file names" for 7z. Remembers the last format and level.
  Formats created: **ZIP, 7z, TAR, TAR.GZ, TAR.XZ, TAR.BZ2, GZ, XZ, BZ2, WIM** (GZ/XZ/BZ2 take one file).
  "Compress to ZIP" stays as the one-click option.
- **Editing archives** (ZIP, 7z, TAR, WIM): add files (button, paste or drop, also from another archive),
  new folder, rename (folders move their contents), delete (asks first: no Recycle Bin in archives), "Test archive".
  Name clashes become "name (2).ext". Compound archives (.tar.gz) and split archives stay read-only.
- **Passwords**: a prompt when an archive needs one (also 7z with hidden names, which can't even be listed without it),
  wrong passwords are caught, the password is kept for the session (memory only). Edits keep the archive encrypted.
- More formats read: zipx, lzh, arj, cpio, rpm, deb, xar, dmg, vhd(x), vmdk, vdi, qcow2, squashfs, swm/esd, .001 parts.
- Fixed: tar.xz/tar.bz2 listed as empty; a folder deleted and made again between jobs failed (Emscripten's cache:
  drives are now unmounted after every job).

### Phase 5, step 4: image viewer ✅ (13 Dec 2026)
- Double-click an image: full-window viewer (`ImageViewer.tsx`) over the file list, every image of the folder in order.
- Fit to window (never enlarged), wheel zoom at the cursor, +/−, 0 fit, 1 for 100 %, drag to pan, double-click toggles.
- Rotate (R / Shift+R), slideshow (Space), full screen (F / F11), filmstrip, Delete (Recycle Bin), Enter for the default app.
- Formats Chromium can't show (TIFF, HEIC with the Windows codec) go through Windows' thumbnailer at up to 2560 px.
- Images inside archives work (extracted one by one; the next and previous ones aren't preloaded there).
- 60–90 ms per image; a 6000 × 4000 JPEG opens in about 80 ms.

### Phase 5, step 5: performance ✅ (13 Dec 2026)
Measured with a 20,200-item folder:

| | Before | After |
|---|---|---|
| Open the folder | 29 s (and up to 46 s) | 0.3 s for names, then sizes and dates |
| Click a file / arrow key | 6.8 s / 5.8 s | 26 ms / 24 ms |
| Sort by type | 15.6 s | 0.2 s |
| Select all / Cut | 7.6 s / 9.7 s | 24 ms / 25 ms |
| Switch to icons view | 39 s | 63 ms |

- **Virtual list**: only the rows in view are rendered (about 25 instead of 20,000); details and icons view.
  Row sizes are fixed (`ROW_H`, `GRID_H` in `FilesApp.tsx`, matching `styles.css`).
- **Two-step listing** for folders over 1,500 items: names first (`readdir` only), sizes and dates right after.
  Windows makes each stat slow (about 60 µs, mostly antivirus), so this is what the user waits for.
- **Live updates by name**: the folder watcher sends the changed names; only those are read again
  (a download growing in a big folder no longer re-reads the whole folder).
- Sorting: own natural-order compare for plain names (the collator's first sort of 20,000 names took 850 ms; same
  order, checked against `Intl.Collator`), sort keys worked out once, a path → position map instead of `findIndex`,
  the cut-files check is a Set instead of `includes` per row.
- Also fixed: Shift+↓ held down only ever selected two items; PageUp/PageDown move through the list.

### Phase 5, step 6: fast search ✅ (13 Dec 2026)
- The search box searches **every folder inside** the current one (or every drive in This PC) as you type;
  the folder icon in the box switches back to filtering just this folder. Inside archives it filters.
- Words must all be in the name (`tax 2024`), `*` and `?` are wildcards (`*.pdf`, `IMG_????.jpg`), "quotes" for phrases.
  Best matches first (whole name, then start of name, then start of a word); click a column to sort.
- Results show a **Folder** column; right-click → Open file location (Ctrl+Enter); Backspace/Esc go back to the folder.
  Hidden items follow "Show hidden items" (AppData and the like are left out).
- How it's fast (`searchWorker.ts`, in its own utility process):
  - An index per searched folder: names, parents and flags in flat arrays; a search is one pass (560,000 names in 30–90 ms).
  - Folders are read 32 at a time with `readdir` only (UV_THREADPOOL_SIZE 24). The first search streams results
    while reading; with a breadth-first walk, `C:\Windows\notepad.exe` shows within 0.5 s although reading all of C:
    takes about 3 minutes the first time (18 s when Windows has the folders cached).
  - A recursive watcher keeps the index current (changes applied in the background, 2,000 at a time).
  - The index is saved (`%APPDATA%\Facet\files\search-index`) and loaded at the next start: results within a second
    while the folders are read again behind it ("checking for changes…"). Focusing the box loads it ahead.
  - An index of a folder also answers searches in every folder inside it.
- Measured (dev build): typing to results 100–250 ms in the home folder (217,000 names) and on C: (560,000 names).

### Next (0.2.1)
- **Git**: the project is on GitHub (PenguinTech-official/Facet-version-control), branch main.
- **Vexa progress redesign** (option B): a pill with a progress ring in the status bar opens a downloads-style
  list (coloured tile per job, bar, speed, time left, pause or cancel; Pause all, Clear finished). It opens by itself
  for a new or failed job and closes on a click outside or Esc. Replaces the 0.2.0 panel above the status bar.
- **Elaris signatures and offline** (option B): a signature library (main/mail.ts, signatures.json; HTML cleaned by
  DOMPurify in SettingsDialog.tsx and checked again in main) with per-account defaults for new mail and replies and a
  picker under the draft; pasted logos are sent as cid: attachments. Drafts keep the quote apart (Draft.quote) so the
  signature goes between the text and the quote. Offline: main/mailCache.ts keeps folders, folder lists and messages
  (opened ones, plus the Inbox's last N days fetched in the background with BODY.PEEK) in mail-cache\<account>;
  calls fall back to it when the server can't be reached (mail:status tells the UI), and an offline account is checked
  every 30 s. Sending offline queues the finished MIME in outbox\ (sent on reconnect, every minute, or Send now).
  Tested against a local IMAP/SMTP server with its own test certificate, including stopping and restarting it.
- **Installer: desktop shortcuts** (option A): an nsDialogs page (customPageAfterChangeDir) with one checkbox per app;
  choices in HKCU\Software\Facet\Shortcuts, read in customInit (else the shortcuts that exist, else Auralis, Vexa,
  Elaris). Updates skip the page and keep the choice; the uninstall step of an update leaves shortcuts alone.
- **Installer: sandbox access**: icacls grants ALL APPLICATION PACKAGES read on $INSTDIR. Found on this PC: a Store
  app had given itself full control of %LOCALAPPDATA%\Programs, and Electron 45 refused to start from below it.
- **Updates** (option B, ask first): main/updates.ts with electron-updater from GitHub Releases; autoDownload off;
  one process holds updates\owner.lock and checks (20 s after start, then every 6 h); Later and Skip in
  updates\prefs.json. UpdatePrompt.tsx shows the notes as plain text. Restart and install writes updates\relaunch
  and the installer starts that app with Exec, because electron-builder's start-after-install (through Explorer)
  failed here with "Windows cannot find Facet.exe"; the Finish page's run option uses Exec too. Tested end to end
  with a local feed (FACET_UPDATE_TEST_URL): prompt, Later, Settings check, download, install, Devora reopened.
  No release published yet; code signing skipped for now.

### Auralis redesign (option A: side rail) and Vexa upgrades (in progress)
- Fixed: a link opened by another app while Auralis was closed showed a blank tab (the launch link was ignored).
- Rail (Rail.tsx) with pinned icons, spaces (store.groups; the tab list is kept in rail order), drag to move, a tab
  menu, mute (webview.setAudioMuted; audible from media-started-playing/paused), Ctrl Shift T (store.closed).
- History and bookmarks panels (Library.tsx; browser:history / history-remove / history-clear).
- Session: main/browser/session.ts keeps session.json; the first window of a start takes it (restored tabs start
  asleep); every window saves 0.8 s after a change. Setting browserRestore.
- Known: launching with two links in one command (rare: Windows passes one link per launch) exits before the
  running Auralis gets them; one link per launch works.
- Proxy (main/browser/proxy.ts): system / direct / manual; manual is a PAC script generated from checked values
  (host, port, site patterns), so nothing typed in Settings runs as script. browser:proxy-check for "Check a site".
- Tor (main/browser/tor.ts): bundled tor.exe 0.4.9.18 from Tor Browser 16.0.4's Expert Bundle (scripts/fetch-tor.mjs,
  SHA-256 pinned; signature checked when pinned). Private session proxy = socks5 on a port chosen before Tor starts
  (fail closed); WebRTC disable_non_proxied_udp for private pages; __OwningControllerProcess and will-quit stop it.
  Tested: check.torproject.org confirms Tor; killing tor.exe gives ERR_PROXY_CONNECTION_FAILED; New circuits gives
  a new exit address. Not shipped: geoip tables (only for choosing countries) and bridge transports.
- Vexa tabs and two panes (option A: each pane keeps its own tabs). FilesApp's view became Pane (one per tab, all
  kept mounted, hidden when not shown); VexaWindow holds the sidebar, two tab rows, the shared clipboard and the
  layout (localStorage facet.vexa.layout). Folder watchers and searches now have a slot per tab (fs.watch(dir, slot),
  search slot), the active pane takes keys through useModuleKeys and the window's tab/split keys through useAppKeys.
  F5/F6 with a selection in a split copy/move across; otherwise F5 refreshes and F6 toggles the split.
  Also fixed: the current folder's name in the path bar was shortened first (the last-of-type selector matched the
  filler span).
- Vexa previews, Refine and search inside files (option B). main/office.ts reads .docx/.docm/.odt/.xlsx/.xlsm/.pptx/.pptm
  with its own ZIP (central directory + inflateRawSync) and XML reading, no new dependency: documents as styled blocks,
  sheets up to 300 rows × 40 columns (shared strings, inline strings, booleans), slides as title + lines.
  main/contentSearch.ts walks the folder (skipping node_modules, .git and similar; hidden only when shown), reads text up
  to 8 MB (NUL check, UTF-16 BOM) and Office files up to 64 MB, stops at 500 files, sends hits every 150 ms, one search
  per tab slot. QuickLook.tsx (Space; its own keys while open), Refine.tsx (type/size/date, per tab). Fonts load with
  FontFace from facet-media:, so the page CSP's font-src now allows facet-media:.
  Tested on generated files: a .docx with headings, list and tab; a two-sheet .xlsx; a three-slide .pptx; a TTF; a
  binary file (skipped). Search inside files found all five files with "budget" in 86 ms.
- Facet launcher (the Hub, option B: a flyout) and new names. The apps are called by their own names ("Vexa");
  the Hub is "Facet" (app id hub, --app=hub). main/hub.ts: a frameless flyout (hidden on blur, Alt+F4 hides), a
  tray icon with a menu, a global shortcut (Win+Alt+F, else Win+Alt+Space, else Ctrl+Alt+Space: on this PC the first
  and last were taken), start with Windows via setLoginItemSettings (named app.facet.hub, removed by the uninstaller),
  and a settings window (SettingsPage with a "Facet launcher" section). main/recent.ts: one shared recent.json
  (15 per app, 120 in all, written whole through a temp file); Vexa, Zyvera, Devora, Docura, Lumora, Veyra and Sonora
  add to it, Auralis and Elaris never. The Hub doesn't take the update-checking job (its prompt would go unseen); it
  checks quietly when the flyout opens. Installer: registry names (RegisteredApplications, StartMenuInternet) keep
  the 0.2 "Facet X" names so Windows keeps default-app choices; 0.2 shortcuts are removed and a desktop shortcut that
  existed under the old name is kept under the new one.
- Fixed: WhatsApp Web said Auralis needs "Chrome 100+". The user agent still carried the app's name ("Facet
  Auralis/0.2.2"); the cleanup only removed "Facet/x". It now removes anything between the engine and Chrome/.
- Fixed while testing the Hub: the flyout (no title bar overlay) made the theme's title bar call throw in main.
- Vexa, Explorer parity (menu option A: actions on top; path bar menu). The right-click menu starts with the icon row
  (Cut, Copy, Rename, Share, Delete); submenus sit beside their row instead of over it, and left-out items no longer
  leave stray dividers. Properties (Alt+Enter, Properties.tsx + main/fileProps.ts): size and size on disk, contents,
  dates, drive space, a shortcut's target, Read-only/Hidden (attrib) and a "Windows properties…" button
  (main/winshell.ts, SHObjectProperties). Drives: Format… (SHFormatDrive; never the system or network drives).
  Create shortcut ("X - Shortcut.lnk"). Share = e-mail the files with Elaris (the Windows share sheet needs a real
  window handle, which a helper process can't give). The path bar's chevrons list subfolders or places; its own
  right-click menu copies or edits the address. Typed %VAR%, ~ and shell:names (shell:startup…) go to the folder.
  Drag and drop as in Explorer: same drive moves, other drive copies, Ctrl copies, Shift moves, Alt makes shortcuts;
  drops onto folders, the sidebar and the other pane. The tab row shows only with 2+ tabs.
- Vexa deletes: a locked or protected item is skipped (with a note naming it) instead of failing the job or asking
  for each file, so clearing %temp% works. Shift+Delete now deletes permanently after one confirmation.
- Vexa speed: places are read once per window, drives are checked and measured in parallel with timeouts, `net use`
  is cached (30 s, refreshed in the background), and big or network folders list names first.
- "Open in / Show in Explorer" removed from every app (Vexa, Lumora, Docura, Sonora, Auralis downloads → Vexa).
- Auralis: the blue loading line is back (it was hidden under the card edge); the collapsed rail has a close badge on
  each tab; closed tabs (Ctrl+Shift+T) survive restarts (25 kept); private tabs open in their own private window;
  a connection chip by the shield picks, per window, Settings' road, Direct, the proxy or Tor. Each road is its own
  session (persist:browser-direct, persist:browser-proxy, facet-tor), so sign-ins aren't shared between them. Text
  or a link dropped on the tab rail opens in a new tab. Ctrl+H, Ctrl+Shift+O and Ctrl+Shift+B work inside pages.
- Vexa, next round (A/B picks: icon picker, archive tree, sidebar + Home strip, toolbar row + history menu, preview
  details, side-by-side compare, coloured names + Git column, tinted folders + gallery). Windows icons now come from
  a long-lived PowerShell helper (main/shellIcons.ts: SHGetImageList 48px, PrivateExtractIcons, WScript.Shell for
  shortcut icons); folder icons are desktop.ini IconResource with +s +h / +r as Explorer does. EXIF is read by
  exif.ts (no library). Git runs the user's git (status --porcelain -z, paths from rev-parse --show-prefix so short
  8.3 names still match). Network discovery is saved to network-found.json and pre-warmed 4 s after a window opens.
  Fixed while testing: a read-only shortcut couldn't take a new icon (unlocked for the save, locked again).
- Development: FACET_DEV_APPDATA (unpackaged builds only) moves every Facet folder, so test runs don't touch the
  real profile or its single-instance lock.

### Vexa removed, Zyvera rebuilt (23 Dec 2026)
- Vexa (the file manager) is gone from Facet at the user's request: app id "files", its window, icons, settings,
  search and content search, network page, git, tags, shell-icon helper, Office and 3D previews (three.js uninstalled).
  Sections above about Vexa are history. "Show in folder" in the other apps opens Explorer (fs.showInFolder). The
  installer removes what earlier versions added for it (shortcuts, FacetFiles verbs, the folder default).
- Zyvera has its own window (apps/archiver/ArchiverApp.tsx, layout A: folder tree + table) instead of Vexa's pane.
  Dragging out extracts to the temporary folder first, then starts Windows' drag; it isn't started if the button was
  released meanwhile (Windows would drop at once). The whole window takes drops.
- ZIPs whose names use "\" (Windows PowerShell's Compress-Archive) list but failed to extract: 7-Zip here is a Unix
  build and treats it as a letter. backslashNames() makes the folders first and asks for the names as stored; it
  refuses "..\" names, which 7-Zip's own check misses.
- Testing drags with computer use: the Claude window can sit on top, hidden from screenshots, and take the drop.

### Safety and speed check (23 Dec 2026)
- Files out of a downloaded archive, and mail attachments, get Windows' "from the internet" mark (main/webMark.ts).
- Elaris asks before opening programs, scripts, disk images and web pages (isRiskyFile). mailparser's HTML-to-text step
  is off: domutils under it can be hung by nested HTML and has no compatible fix, so `npm audit` still lists it.
- Devora writes Windows-1252 itself (Node's "latin1" broke € and curly quotes); text it can't hold is saved as UTF-8.
- Facet.exe can't run scripts (fuses set in scripts/vmp-sign.cjs, before signing). node-pty therefore uses its own
  conpty.dll (useConptyDll): its other way forks Facet.exe as Node.
- Veyra's FFmpeg stream pauses when the player has 8 MB waiting. Zyvera's table draws only the rows in view.
- Auralis pop-ups show their site first in the title bar. Tor and proxy windows don't offer "Open in private window".
- Timing tests: a window hidden behind others stops drawing, so measure one app at a time.

### Version 0.2.0 ✅ (13 Dec 2026)
Each step was shown as a mockup first and built after the user picked an option.
1. **Vexa interface**: a progress panel above the status bar (option A) for copy, move, Recycle Bin and archive jobs
   (progress, speed, time left, pause, cancel; a cancelled copy keeps what finished and removes the half-copied file);
   a new right-click menu (groups, icons, an "Open with" submenu with "Choose another app…", a Zyvera submenu, an icon row
   for cut/copy/rename/delete, full keyboard use); themed dropdowns everywhere (Vexa, Devora, settings).
2. **RAR through WinRAR** (option A): see decisions. Recovery record, solid, lock and RAR4 options.
3. **Network page** (option A): mapped drives with free space, computers Windows finds, saved locations, Explorer's
   network shortcuts; "Map network drive" and "Add network location"; `\\computer` lists its shared folders
   (`net view`, or the shell for providers like VMware's `\\vmware-host`); mapped drives are named like Explorer does.
4. **Zyvera, Lumora, Docura** (option A): their own apps, icons, Start menu entries and "Open with" types.
   Zyvera has a start screen (open, pack files, pack a folder) and stays inside its archive.
5. **Sonora** (option B, now playing first): library from the music folders (tags, embedded art or cover.jpg),
   Up next / Library (albums, songs, artists) / Playlists, shuffle, repeat, FFmpeg for WMA/APE and friends,
   Windows media controls and media keys, a mini player that stays on top, the queue remembered between runs.
6. **Elaris** (option B, folder rail): accounts by password (Gmail/Yahoo/iCloud app passwords, any IMAP/SMTP server)
   or Microsoft/Google sign-in; folders with unread counts, list, search, reader (cleaned HTML in a sandboxed frame,
   web pictures blocked until asked), star, unread, archive, move, delete, compose/reply/forward with attachments,
   new mail shown as it arrives (IDLE), `mailto:` links. Tested against a local test server (STARTTLS IMAP, TLS SMTP).

## 4. Next phases

### 0.4.0 (25 Dec 2026)
- **Git in Devora** (option A: side panel): main/git.ts runs the user's git.exe (from PATH, never the project folder);
  status --porcelain=v2, paths through --pathspec-from-file, diffs from cat-file (no textconv). programsIn() looks for
  local config and hooks that run programs: such a repo is "untrusted" until the user agrees (git-trusted.json). .git is
  watched for commits made elsewhere. Pull is --ff-only; "Combine them" is pull --no-rebase. Never forces a push.
  gitStore.ts keeps "busy" until the panel shows the result. Later: blame, history, helping to solve conflicts.
- **Auralis proxy**: sign-in was missing. proxyLogin.ts: HTTP(S) proxies through the app 'login' event; Chromium can't
  sign in to SOCKS5, so a local HTTP relay (random port and password) does it. tryProxy() says what's wrong
  (ProxyProblem.tsx, "Check a site"). parseProxy() reads pasted addresses. The default host is empty now: 127.0.0.1:1080
  looked like a proxy that was set up. Tested with local HTTP and SOCKS5 proxies, with and without sign-in.
  Not handled: sites' own sign-in boxes (HTTP Basic, as some routers and recorders use).
- **Auralis tabs**: 4 px apart, outlines drawn inside; rounded rectangles, 40 px rounded squares when the rail is folded.

### 0.6.0 (25 Dec 2026)
- **Chrome extensions in Auralis** (extensions.ts), normal session only: Electron runs them, electron-chrome-extensions
  (MIT) adds tabs, the button and menus. Import it only after the app is ready (it registers a scheme and would replace
  Facet's). Folders in userData/extensions must keep their path: Chrome makes the id, and so the vault's data, from it.
  Our own pop-up window; the active tab is null on the home page so nothing hidden is filled. removeTab/removeWindow are
  also called for tabs that are closing already: act a moment later, only on what still exists. A message to a window
  whose page is gone throws, and an uncaught error in main shows a box and stops everything.
- **Bitwarden**: from GitHub releases (browser-v*), SHA-256 checked; updates go to bitwarden.next and are swapped in at
  the next start. Tested with a made-up sign-in; a real account was not tested.
- **Limits**: chrome.proxy is refused, so VPN extensions don't work; no side panel; no Firefox add-ons. Proton Mail,
  Calendar and Drive open as websites; Proton VPN needs its Windows app; Proton Pass's extension wasn't tried.
- **Page tools** (pageTools.ts, reader.ts, Tools.tsx): print, PDF, picture-in-picture, reader view in the page itself
  (isolated world, shadow root), Google Translate in a new tab. **Import** from Chrome and Edge (importData.ts, node:sqlite).
- **Address bar** floats over the page and folds; the home page's box has suggestions.

### 0.7.0 (25 Dec 2026)

- **Bitwarden**: its new-password list was wiped at once, because a frame opening in a page made the tab count as loading;
  now only the page itself does (assignTabDetails). Windows are known to extensions before they have a tab (addWindow).
- **Web Store** (webStore.ts): Google's update address gives version, address and SHA-256; the CRX3 signature must be by the
  key the id is made from, and that key goes into the manifest, so the id stays the store's. Updates that want more access
  wait (Saved.asks); others swap in at the next start.
- **Translate** (translate.ts): in place, in isolated world 997. A sentence with its links is one group; numbered <a i=N>
  tags bring the pieces back. Visible text first, hidden last; a MutationObserver follows what the page adds.
- **Touchpad** (preload/gestures.ts): swipes by wheel events; pinch arrives as Ctrl + wheel and zooms the page (the window's
  own visual zoom is locked, or a pinch blew up all of Auralis). A tab reports each mouse notch twice: counted once.
- **YouTube**: the adblocker's page scripts run before the page's first script (preload/adblock.ts, sendSync), each in its own
  function. YouTube itself holds back a directly opened video for up to 17 s when an ad was due.
- **Memory**: the filter lists are built in a helper process (buildFilters.ts): 328 -> 163 MB on the home page.

### 0.8.0 (25 Dec 2026)

- **VPN extensions** (preload/extension.ts, extensionApis.ts): our preload runs before and after the library's and adds
  chrome.proxy, webRequest.onAuthRequired (the sign-in to the VPN's servers) and the WebRTC setting. Chromium also has a
  `browser` object the library leaves incomplete: it is pointed at `chrome`. Access agreed to when adding is confirmed without
  a question; pop-ups that close themselves wait for the answer and for the tab they open. Tested with a made-up VPN and
  Proton VPN's sign-in page; a real Proton account and its servers were not tested.
- **Pins**: only Bitwarden is on the bar by itself. **Back** from a tab's first page goes to the home page (goHome).
- **Search in a site** (siteSearch.ts, suggestions.tsx): built-in, learned (OpenSearch, normal tabs, once per site), own.
- **Force dark mode** (darkMode.ts): Chromium's own, through the page's debugging channel, attached only while it's on.
- **Page errors** (pageProblem.ts, PageProblem.tsx): the DNS alias and a new handshake explain TLS failures; direct
  connections only. accounts.adobe.com is really broken at Adobe; account.adobe.com works.
- Test note: quit with the inspector disconnected, or the app stays open and a killed one loses its last second.
- **Tab preloads must be one file each**: a shared chunk breaks sandboxed preloads. Built browser code lives in out/main/chunks:
  take paths from app.getAppPath().

### 0.5.2 (25 Dec 2026)
- **Netrix sign-in is filled in again after a sign-out** (signIn.ts): it was used once and forgotten, but a camera signs
  you out after a while, and CP Plus then shows its login without loading a page. The sign-in now belongs to the tab
  (WeakMap by WebContents, memory only, gone when the tab closes or sleeps). watch() looks for the boxes every 1.5 s and
  fills them once each time they appear, and only the password box it filled first (page + id, or place): settings pages
  have password boxes too. HTTP Basic/Digest: asked again within 30 s means refused, so it's forgotten, not retried.

### 0.5.1 (25 Dec 2026)
- **Netrix sign-in on CP Plus cameras**: the password box stayed empty, for two reasons. It is a text box masked with CSS
  (-webkit-text-security), which empties itself on focus and takes the text on blur; and the page replaces window.Event,
  so `new Event()` threw and the fill started over. fillScript now finds such boxes, does focus → text → blur once each
  and uses document.createEvent. Tested on the real camera's page with a made-up password (nothing was sent to log in),
  and on an ordinary login page.

### 0.5.0 (25 Dec 2026)
- **Search suggestions** (user's pick: normal tabs only): searchSuggest() in main/browser/index.ts, over the tab's own
  session without cookies; maySuggest() in shared/browser.ts decides what may be sent.
- **Internet Explorer mode** (option A: inside the tab): native/ie/FacetIe.cs (WinForms WebBrowser, x86, built by
  scripts/build-ie.mjs with Windows' csc, so C# 5), one process per tab, JSON lines over stdin/stdout, main/browser/ie.ts.
  Its window is a WS_CHILD of Auralis's window and must be WS_EX_LAYERED: otherwise Chromium paints over it. IeView
  (IeMode.tsx) samples elementFromPoint to hide it under menus. ieSites = hosts; Navigating cancels every other host,
  also in frames. Tested with Windows Media Player's ActiveX playing video; not yet with a real camera's plug-in.
- **Netrix sign-in** (main/browser/signIn.ts): facet-auralis://open?pipe=…&code=… → one-time answer over a named pipe
  → filled once into that host's page (frames too, HTTP Basic/Digest too, IE mode too), only in normal/direct sessions.
  The Netrix half is Netrix.Core/Networking/SignInHandover.cs and Netrix.App/Services/DevicePages.cs.
- The old example proxy 127.0.0.1:1080, saved by versions before 0.4.0, is cleared once.
- **Extensions**: the user said not now.

### 0.4.1 (25 Dec 2026)
- **Tor for a window never started** ("Tor offline"): applyNetwork only started Tor when a page already used its session,
  and none can before the switch. torWindows now remembers the windows set to Tor. TorProblem (ProxyProblem.tsx) shows
  the progress and reopens the page when Tor is ready; choosing Through Tor again retries after an error.

### Phase 5: more file types and Git (done except debugger, snippets)
Vexa (file manager):
1. ~~**Archives**~~ ✅ done, plus the archive manager (create, edit, passwords). Left for later: dragging files out of
   an archive (Windows needs real files when a drag starts); editing .tar.gz and split archives; creating RAR is not possible (see decisions).
2. ~~**PDF viewer**~~ ✅ done, see above (Chromium's viewer instead of pdf.js).
3. **Office previews** (Word, Excel, PowerPoint) through Windows preview handlers, the same system Explorer uses.
4. ~~**Image viewer**~~ ✅ done. Left for later: camera RAW files (only if a Windows RAW codec is installed), editing/saving rotation.
5. Font and 3D model previews.
6. Search ideas: search file contents (Devora's search could be reused), filters for size/date/type, saved searches.

Devora (code editor):
7. **Git**: changed files in the tree, branch in the status bar, side-by-side diff, stage, commit, pull, push,
   switch branches, line history (blame). Uses the installed `git.exe`.

Suggested order: ~~archives~~ → ~~PDF~~ → ~~image viewer~~ → ~~search~~ → Git → Office → fonts/3D.

### Phase 6: proxy and VPN (Auralis)
- Proxy support (HTTP, HTTPS, SOCKS5) with per-site rules.
- Tor as an option for private tabs.
- A real VPN needs a server: either the user's own WireGuard server or a paid provider. Decide before building.

### Later / ideas
- Code-sign the installer (removes the SmartScreen warning; needs a code-signing certificate).
- Auto-update (electron-updater with a release host).
- VMP signing for Netflix/Disney+ level DRM (needs your own castlabs EVS account, see section 7).
- Vexa: tabs, dual-pane mode. ✅ Undo, clash dialog, Recycle Bin, disk usage, duplicates, batch rename, tags,
  previews for Markdown and 3D ✅. Git column and colours, Open in Terminal, compare and mirror folders, saved
  searches, Home recents, change icon, archive and hex previews, photo details, folder colours, gallery view ✅.
- Veyra: playlists, casting, video thumbnails on the seek bar.
- Sonora: editing tags, lyrics, an equalizer, gapless playback.
- Elaris: HTML editor for writing, drafts saved on the server, one inbox for all accounts, notifications, inline images (cid:),
  forwarding attachments, contacts.
- Explorer right-click entries ("Extract here with Zyvera", "Open with Lumora") from the installer.
- Devora: extensions/snippets, debugger, settings sync.

## 5. Architecture

```
src/main            Main process: picks the app from --app, windows, settings shared by all apps
  index.ts          Startup, windows, single-instance lock, openApp (start or hand files to another app)
  launch.ts         Command line parsing (--app, files, links)
  settings.ts       Settings file and validation
  browser/          Auralis: sessions, adblocker, downloads, history and bookmarks
  media.ts          ffprobe/FFmpeg, the facet-media:// protocol (files, streams, subtitles, thumbnails)
  fs.ts             File operations for Vexa and file pickers (paths inside archives are handed to archive.ts)
  archive.ts        Archives: index of each archive's folders, extract, open, create, add/remove/rename, passwords, temp files
  archiveWorker.ts  Runs 7-Zip (WASM) in a utility process, one job at a time; maps Windows paths via NODEFS
  search.ts         Vexa's search: IPC, starts searchWorker.ts (its log shows in the dev console as [search])
  searchWorker.ts   Name index per folder, watcher, saved indexes, matching and ranking (utility process)
  paths.ts          uniqueName/uniqueTarget ("name (2).ext"), validName; shared by fs.ts and archive.ts
  jobs.ts           Long jobs with progress, pause and cancel, reported to the window that started them
  transfer.ts       Copy, move and Recycle Bin as jobs (big files in 8 MB pieces)
  winrar.ts         Finds WinRAR's Rar.exe and makes RAR archives with it
  network.ts        Network page: net use / net view / the shell's Network folder, map and disconnect drives
  music.ts          Sonora: library scan (FFprobe tags, covers), playlists, the mini player window
  mail.ts           Elaris: accounts and encrypted secrets, IMAP (imapflow), SMTP (nodemailer), MIME (mailparser)
  oauth.ts          Microsoft and Google sign-in (PKCE, system browser, loopback answer)
  editor.ts         Devora: reading/writing with encodings, search, folder watching, terminals (node-pty)
  drm.ts            Widevine setup (castlabs)
src/preload         The typed bridge between the UI and the system (window.facet)
src/shared          Types and constants used by both sides (app list, ids, aliases, IPC channels, file types)
src/renderer/src
  App.tsx           Loads only the current app's UI
  apps/browser      Auralis UI      apps/player   Veyra UI
  apps/files        Vexa UI         apps/editor   Devora UI
  apps/archiver     Zyvera (Vexa's view in zyvera mode)   apps/images  Lumora   apps/pdf  Docura
  apps/music        Sonora UI       apps/mail     Elaris UI (MailApp, AccountDialogs)
  components        TitleBar, AppIcon, CommandPalette, Menu (context menus), Select (themed dropdowns)
  hooks, pages/SettingsPage.tsx, styles.css (one stylesheet, CSS variables for themes)
resources/icons     App icons (SVG sources, generated PNG/ICO)
scripts             make-icons.cjs, make-installer-nsh.mjs (generates build/installer.nsh), vmp-sign.cjs
build               installer.nsh (generated), license.txt (shown by the installer)
```

Key mechanisms:
- `--app=<id>` or the `FACET_APP` variable picks the app. Aliases `auralis`, `veyra`, `vexa`, `devora`, `zyvera`,
  `lumora`, `docura`, `sonora`, `elaris` also work.
- Each app's data is in `%APPDATA%\Facet\<id>`; settings are shared in `%APPDATA%\Facet\settings.json`.
- Taskbar identity: `app.facet.<id>`, also set on each shortcut by the installer.
- Opening a file from another app goes through `openApp`, which starts that app or passes the files to its running window.
- Media goes through a custom `facet-media://` protocol so the UI never gets raw file system access.
- A path inside an archive is a normal-looking path (`D:\x.zip\folder\file.txt`): `fs:list` finds the archive file
  in it and lists from the archive, and `ListResult.archive` tells the UI the folder is read-only.

### Tech stack (exact versions in `package.json` / `package-lock.json`)
castlabs Electron 45.5.0+wvcus · electron-vite 6 · Vite 8 · React 19 · TypeScript 7 · zustand 5 · lucide-react ·
Monaco 0.58 · xterm.js 6 · node-pty 1.1 · marked 18 · DOMPurify 3 · Ghostery adblocker · ffmpeg-static · ffprobe-installer · 7z-wasm 1.2 (7-Zip 24.09) ·
imapflow 2 · nodemailer 10 · mailparser 3 ·
electron-builder 26 (NSIS)

## 6. Setting up on the new PC

1. Install **Node.js** (the old PC used Node 26.13 with npm 11.20; any current Node 24+ should work).
   Optional: **Git** (needed for Phase 5 Git work) and **Python** (only for VMP signing).
2. Unzip the source code to a folder, for example `D:\Claude\facet`.
3. In that folder run:
   ```powershell
   npm install
   ```
   This downloads castlabs Electron (with Widevine) and FFmpeg. `package.json` already allows their
   install scripts (`allowScripts`). If npm still says an install script was blocked, run
   `npm install-scripts ls`, approve `electron` and `ffmpeg-static`, and run `npm install` again.
   If `node_modules\electron\dist\electron.exe` is still missing afterwards (seen on the new PC, 13 Dec 2026:
   npm reported nothing blocked but Electron's download never ran), run `node node_modules\electron\install.js`.
   node-pty's blocked install script is only a compile fallback; its Windows x64 prebuilt binaries are used, so no need to approve it.
4. Check it works:
   ```powershell
   npm run typecheck
   npm run dev -- -- --app=devora
   ```
5. Build the installer when needed: `npm run dist` → `dist\Facet-Setup-0.2.0.exe`.

Not in the zip on purpose (all recreated by the steps above): `node_modules` (≈1 GB, from `npm install`),
`out` (from `npm run build`), `dist` (from `npm run dist`).

**Your app data** (history, bookmarks, settings) is not part of the source. To keep it, copy
`%APPDATA%\Facet` from the old PC to the same place on the new one (close all Facet apps first).

**Not a git repository yet.** Consider `git init` on the new PC so changes are tracked.

## 7. Notes and known limits

- **Installer is not code-signed**: Windows SmartScreen warns on first run ("More info → Run anyway").
- **Netflix/Disney+ DRM** needs VMP signing with your own castlabs EVS account:
  `pip install castlabs-evs`, `python -m castlabs_evs.account signup`, then `$env:FACET_VMP_SIGN = "1"; npm run dist`.
  Other Widevine sites work without it.
- The uninstall entry on the old PC still showed the old names ("Facet (Browser, Player, Files, Editor)");
  `package.json` is fixed, so the next `npm run dist` shows "Facet (Auralis, Veyra, Vexa, Devora)".
- First launch after install can be slow while antivirus scans the new files; the apps retry page loads and FFmpeg streams.
- Devora checks each file on its own (no project `node_modules`), so "module not found" errors are hidden on purpose.
- FFmpeg is GPL v3; 7-Zip is LGPL with the unRAR restriction (both in `build/license.txt`).
- Vexa reads RAR; it creates RAR only when WinRAR is installed (see decisions). It creates 7z, ZIP, TAR and the rest.
- **Elaris sign-in with Microsoft or Google** needs app IDs the user registers (Entra app with redirect `http://localhost`
  and the Exchange Online permissions IMAP.AccessAsUser.All and SMTP.Send; Google Cloud "Desktop app" OAuth client).
  Not tested end to end yet: it needs those IDs. Password accounts were tested against a local test server.
- The installer puts a desktop shortcut for every app (nine now). Limit it to some apps in `make-installer-nsh.mjs` if that's too many.
- Network discovery (computers Windows finds) takes about 30 s; mapped drives and typed `\\computer` paths are instant.
- Testing Elaris locally: a throwaway IMAP/SMTP server (hoodiecrow-imap, smtp-server) with a self-signed certificate,
  trusted for that run only through `NODE_EXTRA_CA_CERTS`. Never turn certificate checks off.
- A search index lives in the search process's memory and grows with the number of names (not measured yet for C:).
  Up to 4 indexes are kept in memory; one inside another is dropped (the outer one answers for it).
- The dev server doesn't rebuild the main process on changes: restart `npm run dev` after editing `src/main` or `src/preload`.
- This PC's C: drive is nearly full (about 7 GB free on 13 Dec 2026). Big archive jobs and `npm run dist` need room.
- Hidden windows slow their timers: UI tests need --disable-background-timer-throttling.
