/** Media types shared by the Player and Files apps. */

export const VIDEO_EXTS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'm2ts', 'mts', '3gp', 'ogv', 'vob', 'divx', 'asf', 'rm', 'rmvb', 'f4v']
export const AUDIO_EXTS = ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'wma', 'alac', 'aiff', 'aif', 'ape', 'mka', 'ac3', 'dts', 'amr', 'wv']
export const SUBTITLE_EXTS = ['srt', 'vtt', 'ass', 'ssa', 'sub']
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg', 'tif', 'tiff', 'heic']
export const TEXT_EXTS = [
  'txt', 'md', 'markdown', 'json', 'js', 'jsx', 'ts', 'tsx', 'css', 'scss', 'html', 'htm', 'xml', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'log',
  'csv', 'tsv', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'ps1', 'bat', 'cmd', 'sql', 'lua', 'swift', 'dart', 'vue', 'svelte', 'env', 'gitignore',
  'mts', 'cts', 'mjs', 'cjs', 'jsonc', 'less', 'gradle', 'properties', 'tex', 'r', 'pl', 'scala', 'graphql', 'proto', 'tf'
]

/**
 * Extensions used both for video and for code: .ts is an MPEG transport stream or TypeScript,
 * .mts an AVCHD video or a TypeScript module. Only the content tells them apart.
 */
export const AMBIGUOUS_EXTS = ['ts', 'mts']
export const isAmbiguous = (p: string): boolean => AMBIGUOUS_EXTS.includes(extOf(p))

export const extOf = (path: string): string => {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export const isVideo = (p: string): boolean => VIDEO_EXTS.includes(extOf(p))
export const isAudio = (p: string): boolean => AUDIO_EXTS.includes(extOf(p))
export const isMedia = (p: string): boolean => isVideo(p) || isAudio(p)
export const isImage = (p: string): boolean => IMAGE_EXTS.includes(extOf(p))
export const isText = (p: string): boolean => TEXT_EXTS.includes(extOf(p)) || !extOf(p)

/**
 * How a file gets to the <video> element:
 * - direct: Chromium plays the file as is
 * - remux: the codecs are fine but the container isn't (MKV, AVI, TS...), so FFmpeg repackages it (cheap)
 * - audio: like remux, but the audio is converted too (AC3, DTS, ...)
 * - transcode: the video codec isn't supported, so FFmpeg converts it (uses more CPU)
 */
export type PlayMode = 'direct' | 'remux' | 'audio' | 'transcode'

export interface MediaTrack {
  /** Index among streams of this type (for -map 0:a:N / 0:s:N). */
  index: number
  codec: string
  language?: string
  title?: string
  channels?: number
  /** Subtitles: text formats can be shown; picture formats (PGS, DVD) can't yet. */
  supported?: boolean
  default?: boolean
  /** External subtitle file next to the video. */
  file?: string
}

export interface MediaInfo {
  path: string
  name: string
  duration: number
  container: string
  hasVideo: boolean
  videoCodec?: string
  width?: number
  height?: number
  fps?: number
  hasCover: boolean
  audio: MediaTrack[]
  subtitles: MediaTrack[]
  mode: PlayMode
  title?: string
  artist?: string
  album?: string
  size: number
}

export interface ResumeEntry {
  t: number
  d: number
  at: number
}

export const MEDIA_IPC = {
  probe: 'media:probe',
  siblings: 'media:siblings',
  getResume: 'media:get-resume',
  setResume: 'media:set-resume',
  recents: 'media:recents'
} as const

/** Builds a facet-media:// address. */
export function mediaUrl(kind: 'file' | 'stream' | 'subs' | 'thumb' | 'cover', path: string, params: Record<string, string | number> = {}): string {
  const q = new URLSearchParams({ p: path, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) })
  return `facet-media://${kind}/?${q.toString()}`
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const s = Math.floor(seconds % 60)
  const m = Math.floor((seconds / 60) % 60)
  const h = Math.floor(seconds / 3600)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}
