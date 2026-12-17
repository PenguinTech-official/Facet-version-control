import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  Disc3,
  FolderOpen,
  FolderPlus,
  ListMusic,
  ListPlus,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCw,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  X,
  ListEnd,
  ListStart,
  Pencil,
  type LucideIcon
} from 'lucide-react'
import { extOf, formatTime, isAudio, mediaUrl } from '@shared/media'
import { DIRECT_AUDIO, type LibraryState, type Playlist, type Track } from '@shared/music'
import { APPS } from '@shared/types'
import { AppIcon } from '../../components/AppIcon'
import { Menu, type MenuEntry } from '../../components/Menu'
import { TitleBar } from '../../components/TitleBar'
import { isTyping, useAppKeys } from '../../hooks/useShortcuts'
import { useStore } from '../../store'

/**
 * Sonora, the music player. Now playing fills the window; beside it are the queue ("Up next"), the library
 * (songs, albums, artists) and playlists. The library is every audio file in the music folders (see main/music.ts).
 */

type Side = 'queue' | 'library' | 'playlists'
type LibView = { kind: 'songs' } | { kind: 'albums' } | { kind: 'artists' } | { kind: 'album'; key: string } | { kind: 'artist'; name: string }
type RepeatMode = 'off' | 'all' | 'one'

const SAVED = 'facet.sonora.session'
/** Long lists show this many rows; search narrows them. */
const MAX_ROWS = 1500
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const coverUrl = (t: Track | undefined): string | null => (!t?.cover ? null : t.cover === t.path ? mediaUrl('cover', t.path) : mediaUrl('file', t.cover))
const albumKey = (t: Track): string => `${(t.albumArtist || t.artist).toLowerCase()}\u0000${t.album.toLowerCase()}`
const byAlbumOrder = (a: Track, b: Track): number => a.disc - b.disc || a.track - b.track || collator.compare(a.title, b.title)
const libraryOrder = (a: Track, b: Track): number =>
  collator.compare(a.albumArtist || a.artist, b.albumArtist || b.artist) || collator.compare(a.album, b.album) || byAlbumOrder(a, b)

function shuffled<T>(list: T[]): T[] {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function Cover({ track, size, className }: { track: Track | undefined; size: number; className?: string }) {
  const url = coverUrl(track)
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [url])
  return (
    <span className={`music-cover${className ? ` ${className}` : ''}`} style={{ width: size, height: size }}>
      {url && !failed ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} /> : <Disc3 size={Math.round(size * 0.42)} />}
    </span>
  )
}

export default function MusicApp() {
  const launch = useStore((s) => s.launch)
  const [lib, setLib] = useState<LibraryState>({ folders: [], tracks: [], scanning: null })
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [queue, setQueue] = useState<Track[]>([])
  /** The queue in its own order, while shuffle is on (to go back to it). */
  const [unshuffled, setUnshuffled] = useState<Track[] | null>(null)
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [loadedDuration, setLoadedDuration] = useState(0)
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('facet.sonora.volume') ?? 1))
  const [muted, setMuted] = useState(false)
  const [repeat, setRepeat] = useState<RepeatMode>('off')
  const [side, setSide] = useState<Side>('queue')
  const [view, setView] = useState<LibView>({ kind: 'albums' })
  const [openPlaylist, setOpenPlaylist] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [mini, setMini] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null)
  const [ask, setAsk] = useState<{ title: string; value: string; onDone(v: string): void } | null>(null)
  const [showFolders, setShowFolders] = useState(false)
  const [notice, setNotice] = useState('')

  const audio = useRef<HTMLAudioElement>(null)
  /** Streamed files (WMA, APE...) restart at a position: the time shown is offset + the element's time. */
  const offset = useRef(0)
  const searchRef = useRef<HTMLInputElement>(null)
  const current = queue[index]
  const duration = current?.duration || loadedDuration

  // ---------- library ----------

  useEffect(() => {
    void window.facet.music.library().then(setLib)
    void window.facet.music.playlists().then(setPlaylists)
    return window.facet.music.onChanged(setLib)
  }, [])

  const byPath = useMemo(() => new Map(lib.tracks.map((t) => [t.path.toLowerCase(), t])), [lib.tracks])
  const toTracks = useCallback(
    async (paths: string[]): Promise<Track[]> => {
      const missing = paths.filter((p) => !byPath.has(p.toLowerCase()))
      const read = missing.length ? await window.facet.music.read(missing) : []
      const extra = new Map(read.map((t) => [t.path.toLowerCase(), t]))
      return paths.map((p) => byPath.get(p.toLowerCase()) ?? extra.get(p.toLowerCase())).filter((t): t is Track => !!t)
    },
    [byPath]
  )

  // ---------- playing ----------

  const load = useCallback((t: Track | undefined, start = 0, autoplay = true) => {
    const el = audio.current
    if (!el || !t) return
    const direct = DIRECT_AUDIO.includes(extOf(t.path))
    offset.current = direct ? 0 : start
    el.src = direct ? mediaUrl('file', t.path) : mediaUrl('stream', t.path, { mode: 'audio', t: start })
    if (direct && start) el.currentTime = start
    setTime(start)
    setLoadedDuration(0)
    if (autoplay) void el.play().catch(() => setPlaying(false))
  }, [])

  /** Replaces the queue and plays from `at`. */
  const playList = useCallback(
    (list: Track[], at = 0, shuffle = false) => {
      if (!list.length) return
      let q = list
      let i = at
      if (shuffle || unshuffled) {
        const first = list[at]
        q = [first, ...shuffled(list.filter((_, n) => n !== at))]
        i = 0
        setUnshuffled(list)
      } else setUnshuffled(null)
      setQueue(q)
      setIndex(i)
      load(q[i])
    },
    [load, unshuffled]
  )

  const jump = useCallback(
    (i: number) => {
      if (i < 0 || i >= queue.length) return
      setIndex(i)
      load(queue[i])
    },
    [queue, load]
  )

  const next = useCallback(
    (auto = false) => {
      if (auto && repeat === 'one') return load(queue[index])
      if (index + 1 < queue.length) return jump(index + 1)
      if (repeat === 'all' && queue.length) return jump(0)
      if (auto) setPlaying(false)
    },
    [repeat, queue, index, jump, load]
  )

  const prev = useCallback(() => {
    // Like every music player: a few seconds in, "previous" starts the song again.
    if (time > 3 || index === 0) return seek(0)
    jump(index - 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time, index, jump])

  const toggle = useCallback(() => {
    const el = audio.current
    if (!el || !current) return
    if (!el.src) return load(current, time)
    if (el.paused) void el.play()
    else el.pause()
  }, [current, load, time])

  function seek(t: number): void {
    const el = audio.current
    if (!el || !current) return
    const to = Math.max(0, Math.min(duration || t, t))
    if (DIRECT_AUDIO.includes(extOf(current.path))) {
      el.currentTime = to
      setTime(to)
    } else load(current, to, !el.paused)
  }

  const toggleShuffle = (): void => {
    if (unshuffled) {
      // Back to the original order, at the song playing now.
      const now = queue[index]
      setQueue(unshuffled)
      setIndex(Math.max(0, unshuffled.findIndex((t) => t.path === now?.path)))
      setUnshuffled(null)
    } else {
      const rest = queue.filter((_, n) => n !== index)
      setUnshuffled(queue)
      setQueue(current ? [current, ...shuffled(rest)] : shuffled(rest))
      setIndex(0)
    }
  }

  const playNext = (list: Track[]): void => {
    if (!queue.length) return playList(list)
    setQueue((q) => [...q.slice(0, index + 1), ...list, ...q.slice(index + 1)])
    setNotice(list.length === 1 ? `“${list[0].title}” plays next` : `${list.length} songs play next`)
  }
  const addToQueue = (list: Track[]): void => {
    if (!queue.length) return playList(list)
    setQueue((q) => [...q, ...list])
    setNotice(list.length === 1 ? `Added “${list[0].title}” to the queue` : `Added ${list.length} songs to the queue`)
  }
  const removeFromQueue = (i: number): void => {
    setQueue((q) => q.filter((_, n) => n !== i))
    if (i < index) setIndex((x) => x - 1)
    else if (i === index) {
      const rest = queue.filter((_, n) => n !== i)
      if (rest.length) load(rest[Math.min(i, rest.length - 1)], 0, playing)
      else audio.current?.pause()
      setIndex(Math.min(i, Math.max(0, rest.length - 1)))
    }
  }

  // Volume
  useEffect(() => {
    if (audio.current) {
      audio.current.volume = volume
      audio.current.muted = muted
    }
    localStorage.setItem('facet.sonora.volume', String(volume))
  }, [volume, muted])

  // ---------- opening files, and the last session ----------

  const openFiles = useCallback(
    async (files: string[]) => {
      const audioFiles = files.filter(isAudio)
      if (!audioFiles.length) return setNotice(`${APPS.music.short} plays music files.`)
      // One file: the rest of its folder follows it, like a CD.
      const paths = audioFiles.length === 1 ? (await window.facet.media.siblings(audioFiles[0])).filter(isAudio) : audioFiles
      const list = await toTracks(paths.length ? paths : audioFiles)
      const at = Math.max(0, list.findIndex((t) => t.path.toLowerCase() === audioFiles[0].toLowerCase()))
      setUnshuffled(null)
      setQueue(list)
      setIndex(at)
      load(list[at])
      // The Hub lists the folder a CD-like play came from, or the file played.
      if (list[at]) window.facet.recent.add(list[at].path)
    },
    [toTracks, load]
  )

  const restored = useRef(false)
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    if (launch.files.length) return void openFiles(launch.files)
    try {
      const s = JSON.parse(localStorage.getItem(SAVED) ?? '') as { paths: string[]; index: number; time: number; repeat?: RepeatMode }
      if (Array.isArray(s.paths) && s.paths.length) {
        void toTracks(s.paths).then((list) => {
          if (!list.length) return
          const i = Math.min(Math.max(0, s.index), list.length - 1)
          setQueue(list)
          setIndex(i)
          setRepeat(s.repeat ?? 'off')
          load(list[i], s.time || 0, false)
        })
      }
    } catch {
      /* first run */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => window.facet.onOpenFiles((files) => void openFiles(files)), [openFiles])

  // Remember the queue and where it was (every few seconds while playing).
  const roundTime = Math.floor(time / 5)
  useEffect(() => {
    if (!restored.current) return
    localStorage.setItem(SAVED, JSON.stringify({ paths: queue.slice(0, 5000).map((t) => t.path), index, time, repeat }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, index, roundTime, repeat])

  // ---------- Windows' media controls and media keys ----------

  useEffect(() => {
    const ms = navigator.mediaSession
    if (!ms) return
    ms.metadata = current
      ? new MediaMetadata({ title: current.title, artist: current.artist, album: current.album, artwork: coverUrl(current) ? [{ src: coverUrl(current)!, sizes: '512x512', type: 'image/jpeg' }] : [] })
      : null
    ms.setActionHandler('play', () => void audio.current?.play())
    ms.setActionHandler('pause', () => audio.current?.pause())
    ms.setActionHandler('nexttrack', () => next())
    ms.setActionHandler('previoustrack', () => prev())
    ms.setActionHandler('seekto', (d) => d.seekTime !== undefined && seek(d.seekTime))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, next, prev])

  useEffect(() => {
    document.title = current ? `${current.title} — ${current.artist || APPS.music.name}` : APPS.music.name
  }, [current])

  useAppKeys((e) => {
    if (isTyping(e)) return false
    const ctrl = e.ctrlKey || e.metaKey
    const k = e.key
    if (k === ' ' || k === 'MediaPlayPause') toggle()
    else if ((ctrl && k === 'ArrowRight') || k === 'MediaTrackNext') next()
    else if ((ctrl && k === 'ArrowLeft') || k === 'MediaTrackPrevious') prev()
    else if (!ctrl && k === 'ArrowRight') seek(time + 10)
    else if (!ctrl && k === 'ArrowLeft') seek(time - 10)
    else if (ctrl && k === 'ArrowUp') setVolume((v) => Math.min(1, v + 0.05))
    else if (ctrl && k === 'ArrowDown') setVolume((v) => Math.max(0, v - 0.05))
    else if (ctrl && k.toLowerCase() === 'f') {
      setSide('library')
      setTimeout(() => searchRef.current?.focus(), 0)
    } else if (k.toLowerCase() === 'm' && !ctrl) setMuted((m) => !m)
    else if (k.toLowerCase() === 's' && !ctrl) toggleShuffle()
    else if (k.toLowerCase() === 'r' && !ctrl) setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))
    else return false
    return true
  })

  // ---------- the small player ----------

  const setMiniMode = (on: boolean): void => {
    setMini(on)
    window.facet.music.mini(on)
  }

  // ---------- library views ----------

  const q = query.trim().toLowerCase()
  const matches = useCallback((t: Track) => !q || `${t.title}\n${t.artist}\n${t.album}\n${t.albumArtist}\n${t.genre}`.toLowerCase().includes(q), [q])
  const songs = useMemo(() => lib.tracks.filter(matches).sort(libraryOrder), [lib.tracks, matches])
  const albums = useMemo(() => {
    const m = new Map<string, Track[]>()
    for (const t of songs) {
      const k = albumKey(t)
      const list = m.get(k)
      if (list) list.push(t)
      else m.set(k, [t])
    }
    return [...m.entries()].map(([key, list]) => ({ key, tracks: list.sort(byAlbumOrder) }))
  }, [songs])
  const artists = useMemo(() => {
    const m = new Map<string, number>()
    for (const t of songs) {
      const a = t.albumArtist || t.artist || 'Unknown artist'
      m.set(a, (m.get(a) ?? 0) + 1)
    }
    return [...m.entries()].sort((a, b) => collator.compare(a[0], b[0]))
  }, [songs])

  // ---------- menus ----------

  const addToPlaylistEntries = (list: Track[]): MenuEntry[] => [
    {
      label: 'New playlist…',
      icon: Plus,
      run: () =>
        setAsk({
          title: 'New playlist',
          value: '',
          onDone: async (name) => setPlaylists(await window.facet.music.savePlaylist({ name, paths: list.map((t) => t.path) }))
        })
    },
    playlists.length ? null : null,
    ...playlists.map((p) => ({
      label: p.name,
      icon: ListMusic,
      run: async () => {
        setPlaylists(await window.facet.music.savePlaylist({ ...p, paths: [...p.paths, ...list.map((t) => t.path)] }))
        setNotice(`Added to ${p.name}`)
      }
    }))
  ]

  const trackMenu = (e: React.MouseEvent, list: Track[], at: number, extra: MenuEntry[] = []): void => {
    e.preventDefault()
    const t = list[at]
    setMenu({
      x: e.clientX,
      y: e.clientY,
      entries: [
        { label: 'Play', icon: Play, run: () => playList(list, at) },
        { label: 'Play next', icon: ListStart, run: () => playNext([t]) },
        { label: 'Add to queue', icon: ListEnd, run: () => addToQueue([t]) },
        { label: 'Add to playlist', icon: ListPlus, sub: addToPlaylistEntries([t]) },
        null,
        ...extra,
        { label: 'Show in Windows Explorer', icon: FolderOpen, run: () => window.facet.fs.showInFolder(t.path) }
      ]
    })
  }

  // ---------- render ----------

  const VolIcon: LucideIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const controls = (
    <div className="music-controls">
      <button className={`icon-btn${unshuffled ? ' pressed' : ''}`} onClick={toggleShuffle} aria-label="Shuffle (S)" title="Shuffle (S)" aria-pressed={!!unshuffled}>
        <Shuffle size={17} />
      </button>
      <button className="icon-btn" onClick={prev} aria-label="Previous (Ctrl+Left)" title="Previous (Ctrl+Left)" disabled={!current}>
        <SkipBack size={20} />
      </button>
      <button className="music-play" onClick={toggle} aria-label={playing ? 'Pause (Space)' : 'Play (Space)'} title={playing ? 'Pause (Space)' : 'Play (Space)'} disabled={!current}>
        {playing ? <Pause size={22} /> : <Play size={22} />}
      </button>
      <button className="icon-btn" onClick={() => next()} aria-label="Next (Ctrl+Right)" title="Next (Ctrl+Right)" disabled={!current}>
        <SkipForward size={20} />
      </button>
      <button
        className={`icon-btn${repeat !== 'off' ? ' pressed' : ''}`}
        onClick={() => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))}
        aria-label={`Repeat: ${repeat === 'off' ? 'off' : repeat === 'all' ? 'all' : 'this song'} (R)`}
        title={`Repeat: ${repeat === 'off' ? 'off' : repeat === 'all' ? 'all' : 'this song'} (R)`}
      >
        {repeat === 'one' ? <Repeat1 size={17} /> : <Repeat size={17} />}
      </button>
    </div>
  )
  const progress = (
    <div className="music-progress">
      <span>{formatTime(time)}</span>
      <input
        type="range"
        min={0}
        max={Math.max(1, duration)}
        step={0.1}
        value={Math.min(time, duration || time)}
        onChange={(e) => seek(Number(e.target.value))}
        style={{ '--fill': `${duration ? (time / duration) * 100 : 0}%` } as React.CSSProperties}
        aria-label="Position"
        disabled={!current}
      />
      <span>{formatTime(duration)}</span>
    </div>
  )

  const element = (
    <audio
      ref={audio}
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onTimeUpdate={(e) => setTime(offset.current + e.currentTarget.currentTime)}
      onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setLoadedDuration(offset.current + e.currentTarget.duration)}
      onEnded={() => next(true)}
      onError={() => {
        const t = queue[index]
        if (!t) return
        // Chromium couldn't play it directly: let FFmpeg convert it.
        const el = audio.current
        if (el && DIRECT_AUDIO.includes(extOf(t.path)) && !el.src.includes('/stream/')) {
          offset.current = 0
          el.src = mediaUrl('stream', t.path, { mode: 'audio', t: 0 })
          void el.play().catch(() => undefined)
          return
        }
        setNotice(`Can't play “${t.title}”. Skipping it.`)
        if (index + 1 < queue.length) jump(index + 1)
      }}
    />
  )

  // The <audio> element stays the same in both layouts (first in the same fragment), so switching doesn't stop the music.
  if (mini) {
    return (
      <>
      {element}
      <div className="music-mini">
        <Cover track={current} size={84} />
        <div className="music-mini-main">
          <div className="music-mini-title" title={current?.title}>
            {current?.title ?? APPS.music.name}
          </div>
          <div className="music-mini-artist">{current?.artist}</div>
          <div className="music-mini-row">
            <button className="icon-btn" onClick={prev} aria-label="Previous">
              <SkipBack size={16} />
            </button>
            <button className="music-play small" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button className="icon-btn" onClick={() => next()} aria-label="Next">
              <SkipForward size={16} />
            </button>
            <span className="spacer" />
            <button className="icon-btn" onClick={() => setMiniMode(false)} aria-label="Back to the full player" title="Back to the full player">
              <Maximize2 size={15} />
            </button>
          </div>
          <span className="music-mini-bar">
            <span style={{ width: `${duration ? (time / duration) * 100 : 0}%` }} />
          </span>
        </div>
      </div>
      </>
    )
  }

  const songRows = (list: Track[], opts: { numbers?: boolean; extra?: (t: Track, i: number) => MenuEntry[] } = {}) => (
    <div className="music-rows" role="list">
      {list.slice(0, MAX_ROWS).map((t, i) => (
        <div
          key={`${t.path}|${i}`}
          role="listitem"
          className={`music-row${current?.path === t.path ? ' now' : ''}`}
          onDoubleClick={() => playList(list, i)}
          onKeyDown={(e) => e.key === 'Enter' && playList(list, i)}
          onContextMenu={(e) => trackMenu(e, list, i, opts.extra?.(t, i))}
          tabIndex={0}
        >
          {opts.numbers ? <span className="music-num">{t.track || ''}</span> : <Cover track={t} size={34} />}
          <span className="music-row-text">
            <span className="music-row-title">{t.title}</span>
            <span className="music-row-sub">{opts.numbers ? t.artist : `${t.artist || 'Unknown artist'} · ${t.album}`}</span>
          </span>
          <span className="music-row-time">{t.duration ? formatTime(t.duration) : ''}</span>
        </div>
      ))}
      {list.length > MAX_ROWS && <p className="music-more">{(list.length - MAX_ROWS).toLocaleString()} more. Search to find them.</p>}
    </div>
  )

  const playBar = (list: Track[]) => (
    <div className="music-playbar">
      <button className="btn primary" onClick={() => playList(list)} disabled={!list.length}>
        <Play size={14} /> Play
      </button>
      <button className="btn" onClick={() => playList(list, Math.floor(Math.random() * list.length), true)} disabled={!list.length}>
        <Shuffle size={14} /> Shuffle
      </button>
      <button className="icon-btn" onClick={() => addToQueue(list)} aria-label="Add to queue" title="Add to queue" disabled={!list.length}>
        <ListEnd size={16} />
      </button>
    </div>
  )

  let library: React.ReactNode
  if (view.kind === 'album') {
    const album = albums.find((a) => a.key === view.key)
    const first = album?.tracks[0]
    library = album ? (
      <>
        <button className="link-btn music-back" onClick={() => setView({ kind: 'albums' })}>
          <ChevronLeft size={14} /> Albums
        </button>
        <div className="music-album-head">
          <Cover track={first} size={96} />
          <div>
            <h3>{first?.album}</h3>
            <p className="setting-hint">
              {first?.albumArtist || first?.artist}
              {first?.year ? ` · ${first.year}` : ''} · {album.tracks.length} songs
            </p>
            {playBar(album.tracks)}
          </div>
        </div>
        {songRows(album.tracks, { numbers: true })}
      </>
    ) : null
  } else if (view.kind === 'artist') {
    const list = songs.filter((t) => (t.albumArtist || t.artist || 'Unknown artist') === view.name)
    library = (
      <>
        <button className="link-btn music-back" onClick={() => setView({ kind: 'artists' })}>
          <ChevronLeft size={14} /> Artists
        </button>
        <h3 className="music-h">{view.name}</h3>
        {playBar(list)}
        {songRows(list)}
      </>
    )
  } else if (view.kind === 'albums') {
    library = (
      <div className="music-albums">
        {albums.slice(0, MAX_ROWS).map((a) => (
          <button key={a.key} className="music-album" onClick={() => setView({ kind: 'album', key: a.key })} onDoubleClick={() => playList(a.tracks)} title={a.tracks[0].album}>
            <Cover track={a.tracks[0]} size={132} />
            <span className="music-album-name">{a.tracks[0].album}</span>
            <span className="music-album-artist">{a.tracks[0].albumArtist || a.tracks[0].artist}</span>
          </button>
        ))}
      </div>
    )
  } else if (view.kind === 'artists') {
    library = (
      <div className="music-rows">
        {artists.map(([name, n]) => (
          <button key={name} className="music-row" onClick={() => setView({ kind: 'artist', name })}>
            <span className="music-cover" style={{ width: 34, height: 34 }}>
              <Music size={15} />
            </span>
            <span className="music-row-text">
              <span className="music-row-title">{name}</span>
              <span className="music-row-sub">{n === 1 ? '1 song' : `${n} songs`}</span>
            </span>
          </button>
        ))}
      </div>
    )
  } else library = songRows(songs)

  const pl = playlists.find((p) => p.id === openPlaylist)
  const plTracks = pl ? pl.paths.map((p) => byPath.get(p.toLowerCase())).filter((t): t is Track => !!t) : []

  return (
    <>
      {element}
      <TitleBar />
      <main
        className="content music-app"
        onClick={() => menu && setMenu(null)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          const files = [...e.dataTransfer.files].map((f) => window.facet.fs.pathForFile(f)).filter(Boolean)
          // Onto a playing queue: add them; otherwise play them.
          if (queue.length && files.length) void toTracks(files.filter(isAudio)).then(addToQueue)
          else void openFiles(files)
        }}
      >
        <section className="music-now" aria-label="Now playing">
          <Cover track={current} size={300} className="big" />
          <div className="music-now-text">
            <h1 title={current?.title}>{current?.title ?? 'Nothing playing'}</h1>
            <p>{current ? [current.artist, current.album].filter(Boolean).join(' · ') : lib.tracks.length ? 'Pick a song, an album or a playlist.' : ' '}</p>
          </div>
          {progress}
          {controls}
          <div className="music-volume">
            <button className="icon-btn" onClick={() => setMuted((m) => !m)} aria-label={muted ? 'Unmute (M)' : 'Mute (M)'} title={muted ? 'Unmute (M)' : 'Mute (M)'}>
              <VolIcon size={16} />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => (setVolume(Number(e.target.value)), setMuted(false))}
              style={{ '--fill': `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
              aria-label="Volume"
            />
            <button className="icon-btn" onClick={() => setMiniMode(true)} aria-label="Mini player" title="Mini player (stays on top)">
              <Minimize2 size={15} />
            </button>
          </div>
          {notice && (
            <p className="music-notice" role="status" onAnimationEnd={() => setNotice('')}>
              {notice}
            </p>
          )}
        </section>

        <aside className={`music-side${side === 'queue' ? '' : ' wide'}`}>
          <div className="music-tabs" role="tablist">
            {(
              [
                ['queue', 'Up next'],
                ['library', 'Library'],
                ['playlists', 'Playlists']
              ] as [Side, string][]
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={side === id} className={`music-tab${side === id ? ' on' : ''}`} onClick={() => setSide(id)}>
                {label}
              </button>
            ))}
          </div>

          {side === 'queue' && (
            <div className="music-pane">
              {queue.length ? (
                <>
                  <div className="music-pane-head">
                    <span className="setting-hint">
                      {queue.length === 1 ? '1 song' : `${queue.length} songs`} · {formatTime(queue.reduce((n, t) => n + t.duration, 0))}
                    </span>
                    <span className="spacer" />
                    <button
                      className="icon-btn"
                      onClick={() => setAsk({ title: 'Save queue as playlist', value: '', onDone: async (name) => setPlaylists(await window.facet.music.savePlaylist({ name, paths: queue.map((t) => t.path) })) })}
                      aria-label="Save as playlist"
                      title="Save as playlist"
                    >
                      <ListPlus size={16} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => {
                        audio.current?.pause()
                        audio.current?.removeAttribute('src')
                        setQueue([])
                        setIndex(0)
                        setTime(0)
                      }}
                      aria-label="Clear the queue"
                      title="Clear the queue"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <div className="music-rows" role="list">
                    {queue.map((t, i) => (
                      <div
                        key={`${t.path}|${i}`}
                        role="listitem"
                        className={`music-row${i === index ? ' now' : ''}${i < index ? ' played' : ''}`}
                        onDoubleClick={() => jump(i)}
                        onKeyDown={(e) => e.key === 'Enter' && jump(i)}
                        onContextMenu={(e) => trackMenu(e, queue, i, [{ label: 'Remove from queue', icon: X, run: () => removeFromQueue(i) }])}
                        tabIndex={0}
                        ref={i === index ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                      >
                        <Cover track={t} size={34} />
                        <span className="music-row-text">
                          <span className="music-row-title">{t.title}</span>
                          <span className="music-row-sub">{t.artist || 'Unknown artist'}</span>
                        </span>
                        <span className="music-row-time">{i === index && playing ? <Volume2 size={14} /> : t.duration ? formatTime(t.duration) : ''}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="music-empty">
                  <ListMusic size={28} />
                  <p>The queue is empty. Play something from your library, or drop music files here.</p>
                  <button className="btn" onClick={() => setSide('library')}>
                    Open library
                  </button>
                </div>
              )}
            </div>
          )}

          {side === 'library' && (
            <div className="music-pane">
              <div className="music-pane-head">
                <label className="music-search">
                  <Search size={14} />
                  <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search songs, artists, albums" aria-label="Search the library" spellCheck={false} />
                  {query && (
                    <button className="icon-btn" onClick={() => setQuery('')} aria-label="Clear search">
                      <X size={13} />
                    </button>
                  )}
                </label>
                <button className="icon-btn" onClick={() => setShowFolders(true)} aria-label="Music folders" title="Music folders">
                  <FolderPlus size={16} />
                </button>
              </div>
              <div className="music-views" role="tablist">
                {(
                  [
                    ['albums', 'Albums'],
                    ['songs', 'Songs'],
                    ['artists', 'Artists']
                  ] as ['albums' | 'songs' | 'artists', string][]
                ).map(([k, label]) => (
                  <button key={k} role="tab" aria-selected={view.kind === k || (k === 'albums' && view.kind === 'album') || (k === 'artists' && view.kind === 'artist')} className={`music-chip${view.kind === k || (k === 'albums' && view.kind === 'album') || (k === 'artists' && view.kind === 'artist') ? ' on' : ''}`} onClick={() => setView({ kind: k })}>
                    {label}
                  </button>
                ))}
                {lib.scanning && (
                  <span className="music-scanning" role="status">
                    <RotateCw size={12} className="spin" /> Reading {lib.scanning.done.toLocaleString()} of {lib.scanning.total.toLocaleString()}
                  </span>
                )}
              </div>
              {lib.tracks.length ? (
                library
              ) : (
                <div className="music-empty">
                  <Music size={28} />
                  <p>
                    {lib.scanning
                      ? 'Looking for music…'
                      : `${APPS.music.short} plays the music in ${lib.folders.length ? lib.folders.join(', ') : 'your music folders'}. There's none there yet.`}
                  </p>
                  <button className="btn" onClick={async () => setLib(await window.facet.music.addFolder())}>
                    <FolderPlus size={14} /> Add a music folder
                  </button>
                </div>
              )}
            </div>
          )}

          {side === 'playlists' && (
            <div className="music-pane">
              {pl ? (
                <>
                  <button className="link-btn music-back" onClick={() => setOpenPlaylist(null)}>
                    <ChevronLeft size={14} /> Playlists
                  </button>
                  <div className="music-pane-head">
                    <h3 className="music-h">{pl.name}</h3>
                    <span className="spacer" />
                    <button className="icon-btn" onClick={() => setAsk({ title: 'Rename playlist', value: pl.name, onDone: async (name) => setPlaylists(await window.facet.music.savePlaylist({ ...pl, name })) })} aria-label="Rename" title="Rename">
                      <Pencil size={15} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={async () => {
                        setPlaylists(await window.facet.music.deletePlaylist(pl.id))
                        setOpenPlaylist(null)
                      }}
                      aria-label="Delete playlist"
                      title="Delete playlist"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  {playBar(plTracks)}
                  {songRows(plTracks, {
                    extra: (_t, i) => [
                      {
                        label: 'Remove from playlist',
                        icon: X,
                        run: async () => setPlaylists(await window.facet.music.savePlaylist({ ...pl, paths: pl.paths.filter((p) => p.toLowerCase() !== plTracks[i].path.toLowerCase()) }))
                      }
                    ]
                  })}
                  {pl.paths.length > plTracks.length && <p className="music-more">{pl.paths.length - plTracks.length} songs aren't in the library any more.</p>}
                </>
              ) : (
                <>
                  <div className="music-pane-head">
                    <button className="btn" onClick={() => setAsk({ title: 'New playlist', value: '', onDone: async (name) => setPlaylists(await window.facet.music.savePlaylist({ name, paths: [] })) })}>
                      <Plus size={14} /> New playlist
                    </button>
                  </div>
                  {playlists.length ? (
                    <div className="music-rows">
                      {playlists.map((p) => (
                        <button key={p.id} className="music-row" onClick={() => setOpenPlaylist(p.id)} onDoubleClick={async () => playList(await toTracks(p.paths))}>
                          <span className="music-cover" style={{ width: 34, height: 34 }}>
                            <ListMusic size={15} />
                          </span>
                          <span className="music-row-text">
                            <span className="music-row-title">{p.name}</span>
                            <span className="music-row-sub">{p.paths.length === 1 ? '1 song' : `${p.paths.length} songs`}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="music-empty">
                      <ListMusic size={28} />
                      <p>No playlists yet. Make one here, or right-click songs and pick "Add to playlist".</p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </aside>

        {menu && <Menu entries={menu.entries} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
        {ask && <AskName {...ask} onCancel={() => setAsk(null)} onSubmit={(v) => (ask.onDone(v), setAsk(null))} />}
        {showFolders && <FoldersDialog lib={lib} onLib={setLib} onClose={() => setShowFolders(false)} />}
      </main>
    </>
  )
}

function AskName({ title, value, onCancel, onSubmit }: { title: string; value: string; onCancel(): void; onSubmit(v: string): void }) {
  const [v, setV] = useState(value)
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form
        className="modal"
        role="dialog"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onCancel()
        }}
        onSubmit={(e) => {
          e.preventDefault()
          if (v.trim()) onSubmit(v.trim())
        }}
      >
        <h3>{title}</h3>
        <input autoFocus className="text-input" value={v} onChange={(e) => setV(e.target.value)} placeholder="Road trip" aria-label="Name" />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!v.trim()}>
            Save
          </button>
        </div>
      </form>
    </div>
  )
}

function FoldersDialog({ lib, onLib, onClose }: { lib: LibraryState; onLib(s: LibraryState): void; onClose(): void }) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal music-folders" role="dialog" aria-label="Music folders" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h3>
          <AppIcon app="music" size={16} /> Music folders
        </h3>
        <p className="setting-hint">{APPS.music.short} shows the music in these folders and every folder inside them.</p>
        <div className="music-folder-list">
          {lib.folders.map((f) => (
            <div key={f} className="music-folder">
              <FolderOpen size={15} />
              <span title={f}>{f}</span>
              <button className="icon-btn" onClick={async () => onLib(await window.facet.music.removeFolder(f))} aria-label={`Remove ${f}`} title="Remove (the files stay where they are)">
                <X size={14} />
              </button>
            </div>
          ))}
          {!lib.folders.length && <p className="setting-hint">No folders.</p>}
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={() => window.facet.music.rescan()}>
            <RotateCw size={14} /> Look again
          </button>
          <span className="spacer" />
          <button className="btn" onClick={async () => onLib(await window.facet.music.addFolder())}>
            <FolderPlus size={14} /> Add folder
          </button>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
