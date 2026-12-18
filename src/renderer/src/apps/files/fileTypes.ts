import {
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  Presentation,
  Type,
  Box,
  HardDrive,
  type LucideIcon
} from 'lucide-react'
import type { FileEntry } from '@shared/fs'
import { AMBIGUOUS_EXTS, AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS } from '@shared/media'
import { ARCHIVE_EXTS } from '@shared/archive'
import { MODEL_EXTS } from './modelExts'

const CODE = ['js', 'jsx', 'ts', 'tsx', 'json', 'html', 'htm', 'css', 'scss', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'ps1', 'bat', 'cmd', 'sql', 'lua', 'swift', 'dart', 'vue', 'svelte', 'xml', 'yml', 'yaml', 'toml']
const TEXT = ['txt', 'md', 'markdown', 'log', 'ini', 'cfg', 'conf', 'rtf', 'doc', 'docx', 'docm', 'odt']
const SHEET = ['csv', 'tsv', 'xls', 'xlsx', 'xlsm', 'ods']
const SLIDES = ['ppt', 'pptx', 'pptm', 'odp']
const FONT = ['ttf', 'otf', 'woff', 'woff2']

export type Kind = 'folder' | 'video' | 'audio' | 'image' | 'code' | 'text' | 'pdf' | 'sheet' | 'slides' | 'font' | 'model' | 'archive' | 'other'

export function kindOf(e: Pick<FileEntry, 'isDir' | 'ext'> & { size?: number }): Kind {
  if (e.isDir) return 'folder'
  const x = e.ext
  // .ts/.mts: TypeScript or video. For icons, size is a good enough guess; opening checks the content.
  if (AMBIGUOUS_EXTS.includes(x)) return (e.size ?? 0) > 1024 * 1024 ? 'video' : 'code'
  if (VIDEO_EXTS.includes(x)) return 'video'
  if (AUDIO_EXTS.includes(x)) return 'audio'
  if (IMAGE_EXTS.includes(x)) return 'image'
  if (x === 'pdf') return 'pdf'
  if (CODE.includes(x)) return 'code'
  if (TEXT.includes(x)) return 'text'
  if (SHEET.includes(x)) return 'sheet'
  if (SLIDES.includes(x)) return 'slides'
  if (FONT.includes(x)) return 'font'
  if (MODEL_EXTS.includes(x)) return 'model'
  if (ARCHIVE_EXTS.includes(x)) return 'archive'
  return 'other'
}

export const KIND_ICON: Record<Kind, LucideIcon> = {
  folder: Folder,
  video: FileVideo,
  audio: FileAudio,
  image: FileImage,
  code: FileCode,
  text: FileText,
  pdf: FileText,
  sheet: FileSpreadsheet,
  slides: Presentation,
  font: Type,
  model: Box,
  archive: FileArchive,
  other: File
}

export const KIND_COLOR: Record<Kind, string> = {
  folder: '#F59E0B',
  video: '#22D3EE',
  audio: '#A855F7',
  image: '#10B981',
  code: '#0EA5E9',
  text: '#94A3B8',
  pdf: '#EF4444',
  sheet: '#22C55E',
  slides: '#F97316',
  font: '#E879F9',
  model: '#38BDF8',
  archive: '#F97316',
  other: '#94A3B8'
}

const NAMES: Partial<Record<Kind, string>> = { video: 'video', audio: 'audio', image: 'image', pdf: 'document', archive: 'archive', sheet: 'spreadsheet', slides: 'presentation', font: 'font', model: '3D model' }

export function typeLabel(e: Pick<FileEntry, 'isDir' | 'ext'>): string {
  if (e.isDir) return 'Folder'
  if (!e.ext) return 'File'
  const k = kindOf(e)
  return `${e.ext.toUpperCase()} ${NAMES[k] ?? 'file'}`
}

export { HardDrive }
