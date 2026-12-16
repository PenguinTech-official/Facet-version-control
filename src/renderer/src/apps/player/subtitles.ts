export interface Cue {
  start: number
  end: number
  lines: string[]
}

function toSeconds(stamp: string): number {
  const parts = stamp.trim().replace(',', '.').split(':').map(Number)
  return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1]
}

/** Parses WebVTT (FFmpeg converts SRT/ASS/embedded subtitles to it). Formatting tags are dropped. */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = []
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n')
    const timing = lines.findIndex((l) => l.includes('-->'))
    if (timing < 0) continue
    const [a, b] = lines[timing].split('-->')
    const start = toSeconds(a)
    const end = toSeconds(b.trim().split(/\s+/)[0])
    const body = lines
      .slice(timing + 1)
      .map((l) => l.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' '))
      .filter((l) => l.trim())
    if (body.length && Number.isFinite(start) && Number.isFinite(end)) cues.push({ start, end, lines: body })
  }
  return cues.sort((x, y) => x.start - y.start)
}

/** Cues showing at time t (binary search, then scan the few that overlap). */
export function activeCues(cues: Cue[], t: number): Cue[] {
  let lo = 0
  let hi = cues.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= t) lo = mid + 1
    else hi = mid
  }
  const out: Cue[] = []
  for (let i = lo - 1; i >= 0 && i >= lo - 20; i--) if (cues[i].end > t) out.unshift(cues[i])
  return out
}
