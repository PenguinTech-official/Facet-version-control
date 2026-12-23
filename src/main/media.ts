import { app, ipcMain, nativeImage, protocol } from 'electron'
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { closeSync, createReadStream, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve as resolvePath } from 'node:path'
import { Readable } from 'node:stream'
import { MEDIA_IPC, extOf, isAmbiguous, isMedia, SUBTITLE_EXTS, type MediaInfo, type MediaTrack, type PlayMode, type ResumeEntry } from '@shared/media'
import { JsonFile } from './jsonFile'
import { addRecent } from './recent'

/**
 * Local media for the Player and Files apps.
 *
 * facet-media://file/?p=PATH     the file itself, with byte ranges so <video> can seek
 * facet-media://stream/?p=PATH&t=SECONDS&mode=remux|audio|transcode&a=AUDIO_TRACK
 *                                FFmpeg repackages/converts the file into fragmented MP4 on the fly
 * facet-media://subs/?p=PATH&s=N  subtitle track N (or an external subtitle file) as WebVTT
 * facet-media://cover/?p=PATH     album art / embedded picture
 * facet-media://thumb/?p=PATH&s=SIZE  Windows shell thumbnail of any file
 */

// ---------- FFmpeg ----------

/** In an installed app the binaries are unpacked next to the archive (asar can't hold executables). */
function binary(path: string): string {
  return path.replace('app.asar', 'app.asar.unpacked')
}

function ffmpegPath(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return binary(require('ffmpeg-static') as string)
}

export function ffprobePath(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return binary((require('@ffprobe-installer/ffprobe') as { path: string }).path)
}

const DIRECT_CONTAINERS = ['mp4', 'm4v', 'mov', 'webm', 'mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'ogv']
const VIDEO_OK = ['h264', 'vp8', 'vp9', 'av1', 'hevc']
const AUDIO_OK = ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_u8', 'alac']
const TEXT_SUBS = ['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'srt']

interface ProbeStream {
  index: number
  codec_type: string
  codec_name?: string
  width?: number
  height?: number
  channels?: number
  avg_frame_rate?: string
  disposition?: { default?: number; attached_pic?: number }
  tags?: Record<string, string>
}

function run(file: string, args: string[], timeout = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })
}

const probeCache = new Map<string, MediaInfo>()

export async function probe(path: string): Promise<MediaInfo> {
  const st = statSync(path)
  const key = `${path}|${st.mtimeMs}|${st.size}`
  const cached = probeCache.get(key)
  if (cached) return cached

  const out = await run(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path])
  const data = JSON.parse(out) as { format?: { duration?: string; format_name?: string; tags?: Record<string, string> }; streams?: ProbeStream[] }
  const streams = data.streams ?? []
  const tag = (t: Record<string, string> | undefined, k: string): string | undefined =>
    t ? (t[k] ?? t[k.toUpperCase()] ?? Object.entries(t).find(([key]) => key.toLowerCase() === k)?.[1]) : undefined

  const videos = streams.filter((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const cover = streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic)
  const v = videos[0]
  const audio: MediaTrack[] = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s, i) => ({ index: i, codec: s.codec_name ?? '?', language: tag(s.tags, 'language'), title: tag(s.tags, 'title'), channels: s.channels, default: s.disposition?.default === 1 }))
  const subtitles: MediaTrack[] = streams
    .filter((s) => s.codec_type === 'subtitle')
    .map((s, i) => ({
      index: i,
      codec: s.codec_name ?? '?',
      language: tag(s.tags, 'language'),
      title: tag(s.tags, 'title'),
      supported: TEXT_SUBS.includes(s.codec_name ?? ''),
      default: s.disposition?.default === 1
    }))
  subtitles.push(...externalSubtitles(path, subtitles.length))

  const ext = extOf(path)
  const videoOk = !v || VIDEO_OK.includes(v.codec_name ?? '')
  const audioOk = audio.every((a) => AUDIO_OK.includes(a.codec) || a.codec.startsWith('pcm_'))
  let mode: PlayMode
  if (!videoOk) mode = 'transcode'
  else if (!audioOk) mode = 'audio'
  else if (DIRECT_CONTAINERS.includes(ext) && (v?.codec_name !== 'hevc' || ext !== 'webm')) mode = 'direct'
  else mode = 'remux'

  const [num, den] = (v?.avg_frame_rate ?? '0/1').split('/').map(Number)
  const info: MediaInfo = {
    path,
    name: basename(path),
    duration: Number(data.format?.duration) || 0,
    container: data.format?.format_name ?? ext,
    hasVideo: !!v,
    videoCodec: v?.codec_name,
    width: v?.width,
    height: v?.height,
    fps: den ? Math.round((num / den) * 100) / 100 : undefined,
    hasCover: cover,
    audio,
    subtitles,
    mode,
    title: tag(data.format?.tags, 'title'),
    artist: tag(data.format?.tags, 'artist'),
    album: tag(data.format?.tags, 'album'),
    size: st.size
  }
  if (probeCache.size > 300) probeCache.delete(probeCache.keys().next().value as string)
  probeCache.set(key, info)
  return info
}

/** Subtitle files next to a video: movie.srt, movie.en.srt, movie.English.ass ... */
function externalSubtitles(videoPath: string, startIndex: number): MediaTrack[] {
  const dir = dirname(videoPath)
  const stem = basename(videoPath, extname(videoPath)).toLowerCase()
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((n) => SUBTITLE_EXTS.includes(extOf(n)) && n.toLowerCase().startsWith(stem))
    .map((n, i) => {
      const middle = basename(n, extname(n)).slice(stem.length).replace(/^[._ -]+/, '')
      return { index: startIndex + i, codec: extOf(n), language: middle || undefined, title: n, supported: extOf(n) !== 'sub', file: join(dir, n) }
    })
}

/** True for MPEG transport streams (.ts/.mts video), false for TypeScript files with the same extension. */
export function isTransportStream(path: string): boolean {
  try {
    const fd = openSync(path, 'r')
    const buf = Buffer.alloc(377)
    const n = readSync(fd, buf, 0, 377, 0)
    closeSync(fd)
    // Packets are 188 bytes and start with 0x47; Blu-ray/AVCHD (.m2ts/.mts) adds a 4-byte timestamp first.
    return (n >= 189 && buf[0] === 0x47 && buf[188] === 0x47) || (n >= 377 && buf[4] === 0x47 && buf[196] === 0x47)
  } catch {
    return false
  }
}

/** Other media files in the same folder, in natural order: the default playlist. */
export function siblings(path: string): string[] {
  const dir = dirname(path)
  try {
    return readdirSync(dir)
      .filter((n) => isMedia(n) && (!isAmbiguous(n) || isTransportStream(join(dir, n))))
      .sort(new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare)
      .map((n) => join(dir, n))
  } catch {
    return [path]
  }
}

// ---------- protocol ----------

const running = new Set<ChildProcess>()

function mimeFor(path: string): string {
  const ext = extOf(path)
  const map: Record<string, string> = {
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
    pdf: 'application/pdf',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon'
  }
  return map[ext] ?? 'application/octet-stream'
}

const CORS = { 'Access-Control-Allow-Origin': '*' } // lets the audio visualizer read samples

/** Serves a file with HTTP range support (needed for seeking). */
function serveFile(path: string, range: string | null): Response {
  const st = statSync(path)
  const type = mimeFor(path)
  const m = range && /bytes=(\d*)-(\d*)/.exec(range)
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
    const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
    if (start >= st.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } })
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
    return new Response(body, {
      status: 206,
      headers: { ...CORS, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${st.size}` }
    })
  }
  const body = Readable.toWeb(createReadStream(path)) as ReadableStream
  return new Response(body, { headers: { ...CORS, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(st.size) } })
}

/** Pipes an FFmpeg process's output into a response; stops FFmpeg when the player lets go. */
function ffmpegResponse(args: string[], type: string): Response {
  const proc = spawn(ffmpegPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(proc)
  let stderr = ''
  proc.stderr!.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-2000)
  })
  proc.on('exit', (code) => {
    running.delete(proc)
    if (code && code !== 255) console.warn('[media] ffmpeg exited', code, stderr.split('\n').slice(-4).join(' | '))
  })
  // FFmpeg is held back when the player has enough: a big file is repackaged far faster than it plays, and all of
  // it would pile up in memory.
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      proc.stdout!.on('data', (chunk: Buffer) => {
        try {
          controller.enqueue(new Uint8Array(chunk))
          if ((controller.desiredSize ?? 0) <= 0) proc.stdout!.pause()
        } catch {
          proc.kill('SIGKILL')
        }
      })
      proc.stdout!.on('end', () => {
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      })
    },
    pull() {
      proc.stdout!.resume()
    },
    cancel() {
      proc.kill('SIGKILL')
    }
  }, new ByteLengthQueuingStrategy({ highWaterMark: 8 * 1024 * 1024 }))
  return new Response(stream, { headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store' } })
}

function streamArgs(path: string, start: number, mode: PlayMode, audioTrack: number, info: MediaInfo | undefined): string[] {
  const a: string[] = ['-hide_banner', '-loglevel', 'error', '-nostdin']
  if (start > 0) a.push('-ss', String(start))
  a.push('-i', path, '-map_metadata', '-1', '-sn', '-dn')
  if (info?.hasVideo !== false) a.push('-map', '0:v:0?')
  a.push('-map', `0:a:${audioTrack}?`)

  if (mode === 'transcode') {
    const big = (info?.height ?? 0) > 1100
    a.push('-c:v', 'libx264', '-preset', big ? 'ultrafast' : 'veryfast', '-tune', 'zerolatency', '-crf', '21', '-pix_fmt', 'yuv420p')
    if (big) a.push('-vf', 'scale=-2:1080') // keep 4K conversions real-time
  } else {
    a.push('-c:v', 'copy')
    if (info?.videoCodec === 'hevc') a.push('-tag:v', 'hvc1')
  }
  const audioCodec = info?.audio[audioTrack]?.codec ?? ''
  if (mode === 'remux' && ['aac', 'mp3', 'opus', 'flac', 'alac'].includes(audioCodec)) a.push('-c:a', 'copy')
  else a.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2')
  a.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mp4', 'pipe:1')
  return a
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const kind = url.hostname
  const path = url.searchParams.get('p') ?? ''
  if (!path || !existsSync(path)) return new Response('Not found', { status: 404 })

  try {
    switch (kind) {
      case 'file':
        return serveFile(path, request.headers.get('range'))

      case 'stream': {
        const t = Math.max(0, Number(url.searchParams.get('t')) || 0)
        const mode = (url.searchParams.get('mode') ?? 'remux') as PlayMode
        const audioTrack = Math.max(0, Number(url.searchParams.get('a')) || 0)
        const info = await probe(path).catch(() => undefined)
        return ffmpegResponse(streamArgs(path, t, mode, audioTrack, info), 'video/mp4')
      }

      case 'subs': {
        const s = Number(url.searchParams.get('s')) || 0
        const info = await probe(path)
        const track = info.subtitles.find((x) => x.index === s)
        if (!track || !track.supported) return new Response('Unsupported subtitles', { status: 415 })
        const args = track.file
          ? ['-hide_banner', '-loglevel', 'error', '-sub_charenc', 'UTF-8', '-i', track.file, '-f', 'webvtt', 'pipe:1']
          : ['-hide_banner', '-loglevel', 'error', '-i', path, '-map', `0:s:${s}`, '-f', 'webvtt', 'pipe:1']
        const text = await run(ffmpegPath(), args, 60_000).catch(async () => {
          // Files that aren't UTF-8: let FFmpeg guess the encoding.
          if (!track.file) throw new Error('subtitle extraction failed')
          return run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', track.file, '-f', 'webvtt', 'pipe:1'], 60_000)
        })
        return new Response(text, { headers: { ...CORS, 'Content-Type': 'text/vtt; charset=utf-8' } })
      }

      case 'cover': {
        // Sonora shows many covers at once (album grid, queue): each is an FFmpeg run, so keep recent ones.
        const key = `${path}|${statSync(path).mtimeMs}`
        let jpeg = coverCache.get(key)
        if (jpeg === undefined) {
          const args = ['-hide_banner', '-loglevel', 'error', '-i', path, '-an', '-map', '0:v:0', '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1']
          const proc = spawn(ffmpegPath(), args, { windowsHide: true })
          const chunks: Buffer[] = []
          proc.stdout.on('data', (c: Buffer) => chunks.push(c))
          await new Promise((r) => proc.on('close', r))
          jpeg = chunks.length ? Buffer.concat(chunks) : null
          if (coverCache.size > 400) coverCache.delete(coverCache.keys().next().value as string)
          coverCache.set(key, jpeg)
        }
        if (!jpeg) return new Response('No cover', { status: 404 })
        return new Response(new Uint8Array(jpeg), { headers: { ...CORS, 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' } })
      }

      case 'thumb': {
        // Up to 2560: Lumora shows TIFF and HEIC through Windows' decoders this way.
        const size = Math.min(2560, Math.max(16, Number(url.searchParams.get('s')) || 128))
        const png = await thumbnail(path, size)
        if (!png) return new Response('No thumbnail', { status: 404 })
        return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=600' } })
      }
    }
  } catch (err) {
    console.warn('[media]', kind, err)
    return new Response(String(err), { status: 500 })
  }
  return new Response('Unknown', { status: 400 })
}

const thumbCache = new Map<string, Buffer | null>()
/** Album art taken out of music files (null: the file has none). */
const coverCache = new Map<string, Buffer | null>()

/** Uses the Windows shell's thumbnails (the same ones Explorer shows), so videos, PDFs and photos all work. */
async function thumbnail(path: string, size: number): Promise<Buffer | null> {
  const st = statSync(path)
  const key = `${path}|${size}|${st.mtimeMs}`
  if (thumbCache.has(key)) return thumbCache.get(key)!
  let png: Buffer | null = null
  try {
    const img = await nativeImage.createThumbnailFromPath(path, { width: size, height: size })
    if (!img.isEmpty()) png = img.toPNG()
  } catch {
    png = null
  }
  if (size > 512) return png // full-size views would fill memory; the browser caches those
  if (thumbCache.size > 2000) thumbCache.delete(thumbCache.keys().next().value as string)
  thumbCache.set(key, png)
  return png
}

// ---------- resume positions & recents ----------

const resume = new Map<string, ResumeEntry>()
const resumeFile = new JsonFile('resume.json', () => Object.fromEntries(resume), 2000)
let recents: string[] = []
const recentsFile = new JsonFile('recents.json', () => recents, 1000)

function loadPlayerData(): void {
  const r = resumeFile.read()
  if (r && typeof r === 'object') {
    for (const [k, v] of Object.entries(r as Record<string, ResumeEntry>)) if (typeof v?.t === 'number') resume.set(k, v)
  }
  const list = recentsFile.read()
  if (Array.isArray(list)) recents = list.filter((x): x is string => typeof x === 'string').slice(0, 30)
}

export function setupMedia(): void {
  protocol.handle('facet-media', handle)
  loadPlayerData()

  // Start each binary once in the background. The first start of a new program can take many seconds
  // while antivirus scans it; better now than when the user presses play.
  setTimeout(() => {
    for (const bin of [ffprobePath(), ffmpegPath()]) execFile(bin, ['-version'], { windowsHide: true }, () => undefined)
  }, 500)

  ipcMain.handle(MEDIA_IPC.probe, (_e, path: unknown) => (typeof path === 'string' ? probe(path) : Promise.reject(new Error('bad path'))))
  ipcMain.handle(MEDIA_IPC.siblings, (_e, path: unknown) => (typeof path === 'string' ? siblings(path) : []))
  /** Same file, same key: "C:/a/b.mkv" and "c:\\a\\b.mkv" are one entry. */
  const key = (p: string): string => (process.platform === 'win32' ? resolvePath(p).toLowerCase() : resolvePath(p))
  ipcMain.handle(MEDIA_IPC.getResume, (_e, p: unknown) => (typeof p === 'string' ? (resume.get(key(p)) ?? null) : null))
  ipcMain.on(MEDIA_IPC.setResume, (_e, p: unknown, t: unknown, d: unknown) => {
    if (typeof p !== 'string' || typeof t !== 'number' || typeof d !== 'number') return
    const path = key(p)
    // Forget the position near the start and the end: next time, start over.
    if (t < 15 || (d > 0 && d - t < 20)) resume.delete(path)
    else resume.set(path, { t, d, at: Date.now() })
    if (resume.size > 1000) {
      const oldest = [...resume.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      resume.delete(oldest[0])
    }
    resumeFile.save()
  })
  ipcMain.handle(MEDIA_IPC.recents, (_e, add: unknown) => {
    if (typeof add === 'string') {
      const full = resolvePath(add)
      recents = [full, ...recents.filter((r) => key(r) !== key(full))].slice(0, 30)
      recentsFile.save()
      addRecent(full) // and the Hub's list
    }
    return recents.filter((r) => existsSync(r))
  })

  app.on('will-quit', () => {
    for (const p of running) p.kill('SIGKILL')
  })
}
