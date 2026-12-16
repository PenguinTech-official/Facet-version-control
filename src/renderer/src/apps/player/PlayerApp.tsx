import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Captions,
  FolderOpen,
  Gauge,
  Info,
  ListVideo,
  Maximize,
  Minimize,
  Music,
  Pause,
  PictureInPicture2,
  Play,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import { AUDIO_EXTS, VIDEO_EXTS, formatTime, isMedia, mediaUrl, type MediaInfo, type PlayMode } from '@shared/media'
import { formatSize } from '@shared/fs'
import { APPS } from '@shared/types'
import { TitleBar } from '../../components/TitleBar'
import { AppIcon } from '../../components/AppIcon'
import { isTyping, useAppKeys } from '../../hooks/useShortcuts'
import { useStore } from '../../store'
import { activeCues, parseVtt, type Cue } from './subtitles'
import { Visualizer } from './Visualizer'

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3]
const NEXT_MODE: Partial<Record<PlayMode, PlayMode>> = { direct: 'remux', remux: 'audio', audio: 'transcode' }
const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

type Menu = null | 'speed' | 'subs' | 'audio'

export default function PlayerApp() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const launchFiles = useStore((s) => s.launch.files)

  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const [playlist, setPlaylist] = useState<string[]>([])
  const [index, setIndex] = useState(-1)
  const [info, setInfo] = useState<MediaInfo | null>(null)
  const [mode, setMode] = useState<PlayMode>('direct')
  /** Stream modes start FFmpeg at `offset`, so the video element's time 0 is `offset` in the file. */
  const [offset, setOffset] = useState(0)
  const [audioTrack, setAudioTrack] = useState(0)
  const [src, setSrc] = useState('')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [buffering, setBuffering] = useState(false)
  const [error, setError] = useState('')
  const [volume, setVolume] = useState(settings.playerVolume)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [subTrack, setSubTrack] = useState(-1)
  const [cues, setCues] = useState<Cue[]>([])
  const [menu, setMenu] = useState<Menu>(null)
  const [showList, setShowList] = useState(false)
  const [showInfo, setShowInfo] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [toast, setToast] = useState<{ text: string; action?: { label: string; run(): void } } | null>(null)
  const [recents, setRecents] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)

  const current = index >= 0 ? playlist[index] : ''
  const duration = info?.duration || 0
  const streamed = mode !== 'direct'
  const audioOnly = info !== null && !info.hasVideo

  // ---------- opening files ----------

  const openFiles = useCallback(async (files: string[]) => {
    const media = files.filter(isMedia)
    if (!media.length) return
    // One file: play the rest of its folder after it. Several files: play exactly those.
    const list = media.length === 1 ? await window.facet.media.siblings(media[0]) : media
    setPlaylist(list)
    setIndex(Math.max(0, list.indexOf(media[0])))
  }, [])

  useEffect(() => {
    window.facet.media.recents().then(setRecents)
    if (launchFiles.length) openFiles(launchFiles)
    return window.facet.onOpenFiles(openFiles)
  }, [launchFiles, openFiles])

  const pickFiles = async (): Promise<void> => {
    const files = await window.facet.fs.pick({
      multi: true,
      filters: [
        { name: 'Media', extensions: [...VIDEO_EXTS, ...AUDIO_EXTS] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    if (files.length) openFiles(files)
  }

  // Load the current file: probe it, pick how to play it, resume where we left off.
  useEffect(() => {
    if (!current) return
    let cancelled = false
    setError('')
    setInfo(null)
    setCues([])
    setSubTrack(-1)
    setAudioTrack(0)
    setBuffering(true)
    setToast(null)
    ;(async () => {
      let probed: MediaInfo
      try {
        probed = await window.facet.media.probe(current)
      } catch {
        if (!cancelled) {
          setError("This file couldn't be read. It may be damaged or not a media file.")
          setBuffering(false)
        }
        return
      }
      if (cancelled) return
      setInfo(probed)
      window.facet.media.recents(current).then(setRecents)
      document.title = `${probed.title || probed.name} — ${APPS.player.name}`

      let start = 0
      const resume = settings.playerResume ? await window.facet.media.getResume(current) : null
      if (resume && resume.t > 0) {
        start = resume.t
        setToast({ text: `Continuing from ${formatTime(resume.t)}`, action: { label: 'Start over', run: () => seekRef.current(0) } })
      }
      const defaultSub = probed.subtitles.find((s) => s.default && s.supported) ?? (settings.playerAutoSubtitles ? probed.subtitles.find((s) => s.supported && s.file) : undefined)
      if (settings.playerAutoSubtitles && defaultSub) setSubTrack(defaultSub.index)

      setMode(probed.mode)
      load(probed.mode, start, 0)
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current])

  /** Points the video element at the file (direct) or at an FFmpeg stream starting at `start`. */
  const load = (m: PlayMode, start: number, track: number): void => {
    pendingStart.current = m === 'direct' ? start : 0
    setOffset(m === 'direct' ? 0 : start)
    setSrc(m === 'direct' ? mediaUrl('file', current) : mediaUrl('stream', current, { t: start.toFixed(2), mode: m, a: track }))
    shouldPlay.current = true
  }
  const pendingStart = useRef(0)
  const shouldPlay = useRef(true)

  // A stream that hasn't delivered anything after a while (FFmpeg's first start can be slow while antivirus
  // scans it): ask for it again, once.
  useEffect(() => {
    if (!src || mode === 'direct') return
    const t = setTimeout(() => {
      const el = v()
      if (el && el.readyState === 0 && !el.error && !src.includes('&retry=')) setSrc(`${src}&retry=1`)
    }, 12_000)
    return () => clearTimeout(t)
  }, [src, mode])

  // ---------- subtitles ----------

  useEffect(() => {
    if (subTrack < 0 || !current) return setCues([])
    let cancelled = false
    fetch(mediaUrl('subs', current, { s: subTrack }))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => !cancelled && setCues(parseVtt(text)))
      .catch(() => !cancelled && setToast({ text: "These subtitles couldn't be loaded." }))
    return () => {
      cancelled = true
    }
  }, [subTrack, current])

  const shownCues = useMemo(() => (cues.length ? activeCues(cues, time) : []), [cues, time])

  // ---------- playback ----------

  const v = (): HTMLVideoElement | null => videoRef.current

  const seek = (t: number): void => {
    const target = Math.max(0, Math.min(duration || Infinity, t))
    const el = v()
    if (!el) return
    setTime(target)
    if (!streamed) el.currentTime = target
    else {
      shouldPlay.current = !el.paused
      load(mode, target, audioTrack) // restart FFmpeg at the new position
    }
  }
  const seekRef = useRef(seek)
  seekRef.current = seek

  const togglePlay = (): void => {
    const el = v()
    if (!el || !src) return
    if (el.paused) el.play().catch(() => undefined)
    else el.pause()
  }

  const next = (step: 1 | -1): void => {
    const i = index + step
    if (i >= 0 && i < playlist.length) setIndex(i)
  }

  const changeAudio = (track: number): void => {
    setAudioTrack(track)
    setMenu(null)
    // Chromium can only play a file's first audio track, so other tracks go through FFmpeg.
    const m: PlayMode = mode === 'direct' ? 'remux' : mode
    setMode(m)
    shouldPlay.current = !v()?.paused
    load(m, time, track)
  }

  const saveResume = useCallback(() => {
    if (current && duration > 0 && settings.playerResume) window.facet.media.setResume(current, time, duration)
  }, [current, duration, time, settings.playerResume])
  const saveRef = useRef(saveResume)
  saveRef.current = saveResume

  useEffect(() => {
    const timer = setInterval(() => saveRef.current(), 5000)
    const onUnload = (): void => saveRef.current()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      clearInterval(timer)
      window.removeEventListener('beforeunload', onUnload)
      saveRef.current()
    }
  }, [])

  // Video element events.
  const onLoadedMetadata = (): void => {
    const el = v()!
    el.volume = volume
    el.muted = muted
    el.playbackRate = rate
    if (pendingStart.current > 0) el.currentTime = pendingStart.current
    if (shouldPlay.current) el.play().catch(() => undefined)
  }
  const onTimeUpdate = (): void => {
    const el = v()!
    setTime(offset + el.currentTime)
  }
  const onError = (): void => {
    const fallback = NEXT_MODE[mode]
    if (fallback && info) {
      // Chromium couldn't play it this way; try the next, more compatible way from the same spot.
      setMode(fallback)
      load(fallback, time, audioTrack)
      return
    }
    setBuffering(false)
    setError("This file can't be played. The format may be unsupported or the file may be damaged.")
  }
  const onEnded = (): void => {
    saveRef.current()
    if (index < playlist.length - 1) setIndex(index + 1)
    else setPlaying(false)
  }

  useEffect(() => {
    const el = v()
    if (el) el.volume = volume
  }, [volume])
  useEffect(() => {
    const el = v()
    if (el) el.muted = muted
  }, [muted])
  useEffect(() => {
    const el = v()
    if (el) el.playbackRate = rate
  }, [rate])

  const commitVolume = (val: number): void => {
    setVolume(val)
    setMuted(val === 0)
    update({ playerVolume: val })
  }

  // ---------- full screen & controls ----------

  const toggleFullscreen = (): void => {
    if (document.fullscreenElement) document.exitFullscreen()
    else stageRef.current?.requestFullscreen()
  }
  useEffect(() => {
    const onChange = (): void => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const hideTimer = useRef<NodeJS.Timeout | null>(null)
  const poke = (): void => {
    setControlsVisible(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setControlsVisible(false), 2500)
  }
  const controlsShown = controlsVisible || !playing || menu !== null || audioOnly || !src

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(t)
  }, [toast])

  // ---------- keyboard ----------

  const flash = (text: string): void => setToast({ text })

  useAppKeys((e) => {
    if (isTyping(e)) return false
    const k = e.key.toLowerCase()
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && k === 'o') return pickFiles(), true
    if (ctrl) return false
    switch (k) {
      case ' ':
      case 'k':
        togglePlay()
        break
      case 'arrowleft':
        seek(time - (e.shiftKey ? 30 : 5))
        break
      case 'arrowright':
        seek(time + (e.shiftKey ? 30 : 5))
        break
      case 'j':
        seek(time - 10)
        break
      case 'l':
        seek(time + 10)
        break
      case 'arrowup':
        commitVolume(Math.min(1, Math.round((volume + 0.05) * 100) / 100))
        flash(`Volume ${Math.round(Math.min(1, volume + 0.05) * 100)}%`)
        break
      case 'arrowdown':
        commitVolume(Math.max(0, Math.round((volume - 0.05) * 100) / 100))
        flash(`Volume ${Math.round(Math.max(0, volume - 0.05) * 100)}%`)
        break
      case 'm':
        setMuted((m) => !m)
        break
      case 'f':
        toggleFullscreen()
        break
      case 'n':
      case 'pagedown':
        next(1)
        break
      case 'p':
      case 'pageup':
        next(-1)
        break
      case '[':
      case ']': {
        const i = SPEEDS.indexOf(rate)
        const r = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? 3 : i) + (k === ']' ? 1 : -1)))]
        setRate(r)
        flash(`Speed ${r}×`)
        break
      }
      case 'c':
      case 's': {
        const subs = (info?.subtitles ?? []).filter((s) => s.supported)
        const pos = subs.findIndex((s) => s.index === subTrack)
        const nextSub = pos + 1 < subs.length ? subs[pos + 1].index : -1
        setSubTrack(nextSub)
        flash(nextSub < 0 ? 'Subtitles off' : `Subtitles: ${trackLabel(subs.find((s) => s.index === nextSub)!)}`)
        break
      }
      case 'i':
        setShowInfo((x) => !x)
        break
      case 'escape':
        if (menu) setMenu(null)
        else return false
        break
      default:
        if (/^[0-9]$/.test(k) && duration) seek((duration * Number(k)) / 10)
        else return false
    }
    poke()
    return true
  })

  // ---------- drag and drop ----------

  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDragOver(false)
    const files = [...e.dataTransfer.files].map((f) => window.facet.fs.pathForFile(f)).filter(Boolean)
    if (files.length) openFiles(files)
  }

  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const title = info ? info.title || info.name : current ? baseName(current) : ''

  return (
    <>
      {!fullscreen && (
        <TitleBar showName={!title}>
          {title && (
            <div className="player-title" title={current}>
              {title}
              {info?.artist && <span className="player-artist"> — {info.artist}</span>}
            </div>
          )}
        </TitleBar>
      )}
      <main
        className={`content player${dragOver ? ' drag-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <div
          ref={stageRef}
          className={`player-stage${controlsShown ? '' : ' hide-cursor'}`}
          onMouseMove={poke}
          onClick={(e) => {
            if (e.target === e.currentTarget || (e.target as HTMLElement).tagName === 'VIDEO') {
              if (menu) setMenu(null)
              else togglePlay()
            }
          }}
          onDoubleClick={(e) => (e.target as HTMLElement).closest('.player-controls') === null && toggleFullscreen()}
        >
          {src ? (
            <video
              ref={videoRef}
              key={current}
              src={src}
              crossOrigin="anonymous"
              className={audioOnly ? 'audio-only' : ''}
              onLoadedMetadata={onLoadedMetadata}
              onTimeUpdate={onTimeUpdate}
              onPlay={() => setPlaying(true)}
              onPause={() => {
                setPlaying(false)
                saveRef.current()
              }}
              onWaiting={() => setBuffering(true)}
              onPlaying={() => setBuffering(false)}
              onCanPlay={() => setBuffering(false)}
              onError={onError}
              onEnded={onEnded}
            />
          ) : current ? null : (
            <EmptyState recents={recents} onOpen={pickFiles} onPick={(p) => openFiles([p])} />
          )}

          {audioOnly && info && (
            <div className="audio-art">
              {info.hasCover ? <img src={mediaUrl('cover', current)} alt="" /> : <span className="audio-art-placeholder"><Music size={64} /></span>}
              <div className="audio-meta">
                <div className="audio-title">{info.title || info.name}</div>
                {(info.artist || info.album) && <div className="setting-hint">{[info.artist, info.album].filter(Boolean).join(' · ')}</div>}
              </div>
              <Visualizer video={videoRef} playing={playing} />
            </div>
          )}

          {shownCues.length > 0 && (
            <div className={`subtitles${controlsShown ? ' raised' : ''}`}>
              {shownCues.flatMap((c) => c.lines).map((line, i) => (
                <span key={i}>{line}</span>
              ))}
            </div>
          )}

          {buffering && current && !error && <div className="player-spinner" aria-label="Loading" />}

          {error && (
            <div className="player-error">
              <p>{error}</p>
              {playlist.length > 1 && index < playlist.length - 1 && (
                <button className="btn" onClick={() => next(1)}>
                  Play next file
                </button>
              )}
            </div>
          )}

          {toast && (
            <div className="player-toast">
              <span>{toast.text}</span>
              {toast.action && (
                <button
                  className="btn"
                  onClick={() => {
                    toast.action!.run()
                    setToast(null)
                  }}
                >
                  {toast.action.label}
                </button>
              )}
            </div>
          )}

          {showInfo && info && <InfoPanel info={info} mode={mode} onClose={() => setShowInfo(false)} />}

          {src && (
            <div className={`player-controls${controlsShown ? '' : ' hidden'}`} onClick={(e) => e.stopPropagation()}>
              <SeekBar time={time} duration={duration} onSeek={seek} />
              <div className="player-buttons">
                <button className="tool-btn" onClick={() => next(-1)} disabled={index <= 0} aria-label="Previous (P)" title="Previous (P)">
                  <SkipBack size={18} />
                </button>
                <button className="tool-btn play" onClick={togglePlay} aria-label={playing ? 'Pause (Space)' : 'Play (Space)'} title={playing ? 'Pause (Space)' : 'Play (Space)'}>
                  {playing ? <Pause size={22} /> : <Play size={22} />}
                </button>
                <button className="tool-btn" onClick={() => next(1)} disabled={index >= playlist.length - 1} aria-label="Next (N)" title="Next (N)">
                  <SkipForward size={18} />
                </button>
                <div className="volume">
                  <button className="tool-btn" onClick={() => setMuted((m) => !m)} aria-label={muted ? 'Unmute (M)' : 'Mute (M)'} title="Mute (M)">
                    <VolumeIcon size={18} />
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    onChange={(e) => commitVolume(Number(e.target.value))}
                    aria-label="Volume"
                    style={{ '--fill': `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
                  />
                </div>
                <span className="player-time">
                  {formatTime(time)} <span className="dim">/ {formatTime(duration)}</span>
                </span>
                <span className="spacer" />
                {streamed && (
                  <span className="mode-chip" title="Played through FFmpeg because Chromium can't play this file as is">
                    {mode === 'transcode' ? 'Converting' : 'FFmpeg'}
                  </span>
                )}
                <MenuButton open={menu === 'speed'} onToggle={() => setMenu(menu === 'speed' ? null : 'speed')} icon={<Gauge size={18} />} label={`Speed (${rate}×)`}>
                  {SPEEDS.map((r) => (
                    <button key={r} className={`menu-item${r === rate ? ' on' : ''}`} onClick={() => (setRate(r), setMenu(null))}>
                      {r === 1 ? 'Normal' : `${r}×`}
                    </button>
                  ))}
                </MenuButton>
                {info && info.subtitles.length > 0 && (
                  <MenuButton open={menu === 'subs'} onToggle={() => setMenu(menu === 'subs' ? null : 'subs')} icon={<Captions size={18} />} label="Subtitles (S)" active={subTrack >= 0}>
                    <button className={`menu-item${subTrack < 0 ? ' on' : ''}`} onClick={() => (setSubTrack(-1), setMenu(null))}>
                      Off
                    </button>
                    {info.subtitles.map((s) => (
                      <button key={s.index} className={`menu-item${s.index === subTrack ? ' on' : ''}`} disabled={!s.supported} onClick={() => (setSubTrack(s.index), setMenu(null))} title={s.supported ? undefined : "Picture-based subtitles can't be shown yet"}>
                        {trackLabel(s)}
                      </button>
                    ))}
                  </MenuButton>
                )}
                {info && info.audio.length > 1 && (
                  <MenuButton open={menu === 'audio'} onToggle={() => setMenu(menu === 'audio' ? null : 'audio')} icon={<AudioLines size={18} />} label="Audio track">
                    {info.audio.map((a) => (
                      <button key={a.index} className={`menu-item${a.index === audioTrack ? ' on' : ''}`} onClick={() => changeAudio(a.index)}>
                        {trackLabel(a)}
                      </button>
                    ))}
                  </MenuButton>
                )}
                <button className={`tool-btn${showList ? ' pressed' : ''}`} onClick={() => setShowList((x) => !x)} aria-label="Playlist" title="Playlist">
                  <ListVideo size={18} />
                </button>
                <button className={`tool-btn${showInfo ? ' pressed' : ''}`} onClick={() => setShowInfo((x) => !x)} aria-label="File info (I)" title="File info (I)">
                  <Info size={18} />
                </button>
                {!audioOnly && (
                  <button className="tool-btn" onClick={() => v()?.requestPictureInPicture().catch(() => undefined)} aria-label="Picture in picture" title="Picture in picture">
                    <PictureInPicture2 size={18} />
                  </button>
                )}
                <button className="tool-btn" onClick={toggleFullscreen} aria-label="Full screen (F)" title="Full screen (F)">
                  {fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                </button>
              </div>
            </div>
          )}

          {dragOver && <div className="drop-hint">Drop to play</div>}
        </div>

        {showList && (
          <aside className="playlist">
            <div className="playlist-head">
              <span className="setting-label">Playlist</span>
              <span className="setting-hint">{playlist.length} files</span>
              <button className="icon-btn" onClick={pickFiles} aria-label="Open files" title="Open files (Ctrl+O)">
                <FolderOpen size={15} />
              </button>
              <button className="icon-btn" onClick={() => setShowList(false)} aria-label="Close playlist">
                <X size={15} />
              </button>
            </div>
            <div className="playlist-items">
              {playlist.map((p, i) => (
                <button key={p} className={`playlist-item${i === index ? ' on' : ''}`} onClick={() => setIndex(i)} title={p}>
                  <span className="playlist-num">{i === index && playing ? <AudioLines size={13} /> : i + 1}</span>
                  <span className="playlist-name">{baseName(p)}</span>
                </button>
              ))}
            </div>
          </aside>
        )}
      </main>
    </>
  )
}

function trackLabel(t: { language?: string; title?: string; codec: string; channels?: number; file?: string; index: number }): string {
  const lang = t.language && t.language !== 'und' ? languageName(t.language) : ''
  const parts = [t.file ? t.title : t.title && t.title !== lang ? t.title : '', lang].filter(Boolean)
  const extra = t.channels ? `${t.channels === 6 ? '5.1' : t.channels === 8 ? '7.1' : t.channels === 2 ? 'stereo' : t.channels === 1 ? 'mono' : `${t.channels} ch`}` : ''
  return `${parts.join(' · ') || `Track ${t.index + 1}`}${extra ? ` (${extra})` : ''}`
}

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: 'language' }).of(code.length === 3 ? code.slice(0, 2) : code) ?? code
  } catch {
    return code
  }
}

function MenuButton(props: { open: boolean; onToggle(): void; icon: React.ReactNode; label: string; active?: boolean; children: React.ReactNode }) {
  return (
    <div className="popover-anchor">
      <button className={`tool-btn${props.open ? ' pressed' : ''}${props.active ? ' active' : ''}`} onClick={props.onToggle} aria-label={props.label} title={props.label} aria-expanded={props.open}>
        {props.icon}
      </button>
      {props.open && <div className="player-menu">{props.children}</div>}
    </div>
  )
}

function SeekBar({ time, duration, onSeek }: { time: number; duration: number; onSeek(t: number): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null)
  const [drag, setDrag] = useState<number | null>(null)

  const at = (clientX: number): { x: number; t: number } => {
    const r = ref.current!.getBoundingClientRect()
    const x = Math.max(0, Math.min(r.width, clientX - r.left))
    return { x, t: duration ? (x / r.width) * duration : 0 }
  }
  const shown = drag ?? time
  const pct = duration ? Math.min(100, (shown / duration) * 100) : 0

  return (
    <div
      ref={ref}
      className="seekbar"
      role="slider"
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(time)}
      aria-valuetext={formatTime(time)}
      tabIndex={-1}
      onPointerMove={(e) => {
        const p = at(e.clientX)
        setHover(p)
        if (drag !== null) setDrag(p.t)
      }}
      onPointerLeave={() => setHover(null)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag(at(e.clientX).t)
      }}
      onPointerUp={(e) => {
        if (drag === null) return
        onSeek(at(e.clientX).t)
        setDrag(null)
      }}
    >
      <div className="seek-track">
        <div className="seek-fill" style={{ width: `${pct}%` }} />
        <div className="seek-thumb" style={{ left: `${pct}%` }} />
      </div>
      {hover && duration > 0 && (
        <div className="seek-tip" style={{ left: hover.x }}>
          {formatTime(hover.t)}
        </div>
      )}
    </div>
  )
}

function EmptyState({ recents, onOpen, onPick }: { recents: string[]; onOpen(): void; onPick(p: string): void }) {
  return (
    <div className="player-empty">
      <AppIcon app="player" size={84} tile />
      <h1>{APPS.player.name}</h1>
      <p className="setting-hint">Drop a video or audio file here, or open one. MP4, MKV, AVI, WebM, MOV, MP3, FLAC and most other formats play.</p>
      <button className="btn primary" onClick={onOpen}>
        <FolderOpen size={15} /> Open files
      </button>
      <span className="setting-hint">
        <kbd>Ctrl O</kbd>
      </span>
      {recents.length > 0 && (
        <div className="player-recents">
          <h3>Recent</h3>
          {recents.slice(0, 8).map((p) => (
            <button key={p} className="recent-item" onClick={() => onPick(p)} title={p}>
              {AUDIO_EXTS.includes(p.split('.').pop()?.toLowerCase() ?? '') ? <Music size={15} /> : <Play size={15} />}
              <span>{baseName(p)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function InfoPanel({ info, mode, onClose }: { info: MediaInfo; mode: PlayMode; onClose(): void }) {
  const how: Record<PlayMode, string> = {
    direct: 'Played directly',
    remux: 'Repackaged by FFmpeg (no quality loss)',
    audio: 'Audio converted by FFmpeg',
    transcode: 'Video converted by FFmpeg'
  }
  const rows: [string, string | undefined][] = [
    ['File', info.name],
    ['Size', formatSize(info.size)],
    ['Length', formatTime(info.duration)],
    ['Container', info.container],
    ['Video', info.hasVideo ? `${info.videoCodec} · ${info.width}×${info.height}${info.fps ? ` · ${info.fps} fps` : ''}` : undefined],
    ['Audio', info.audio.map((a) => `${a.codec}${a.channels ? ` ${a.channels}ch` : ''}`).join(', ') || undefined],
    ['Subtitles', info.subtitles.length ? `${info.subtitles.length} track${info.subtitles.length > 1 ? 's' : ''}` : undefined],
    ['Playback', how[mode]]
  ]
  return (
    <div className="info-panel" onClick={(e) => e.stopPropagation()}>
      <div className="playlist-head">
        <span className="setting-label">File info</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close file info">
          <X size={15} />
        </button>
      </div>
      <dl>
        {rows
          .filter(([, v]) => v)
          .map(([k, val]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{val}</dd>
            </div>
          ))}
      </dl>
    </div>
  )
}
