import { useEffect, useRef } from 'react'

/** One AudioContext per page; each <video> can only be connected once. */
let ctx: AudioContext | null = null
const sources = new WeakMap<HTMLMediaElement, AnalyserNode>()

function analyserFor(el: HTMLMediaElement): AnalyserNode {
  let a = sources.get(el)
  if (a) return a
  ctx ??= new AudioContext()
  const src = ctx.createMediaElementSource(el)
  a = ctx.createAnalyser()
  a.fftSize = 256
  a.smoothingTimeConstant = 0.8
  src.connect(a)
  a.connect(ctx.destination)
  sources.set(el, a)
  return a
}

/** Frequency bars for audio files. Draws only while playing. */
export function Visualizer({ video, playing }: { video: React.RefObject<HTMLVideoElement | null>; playing: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const el = video.current
    const c = canvas.current
    if (!el || !c || !playing) return
    let analyser: AnalyserNode
    try {
      analyser = analyserFor(el)
      ctx?.resume()
    } catch {
      return
    }
    const g = c.getContext('2d')!
    const data = new Uint8Array(analyser.frequencyBinCount)
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#7c6bff'
    let raf = 0
    const draw = (): void => {
      const w = (c.width = c.clientWidth * devicePixelRatio)
      const h = (c.height = c.clientHeight * devicePixelRatio)
      analyser.getByteFrequencyData(data)
      g.clearRect(0, 0, w, h)
      const bars = 48
      const gap = 3 * devicePixelRatio
      const bw = (w - gap * (bars - 1)) / bars
      g.fillStyle = accent
      for (let i = 0; i < bars; i++) {
        const v = data[Math.floor((i / bars) * data.length * 0.75)] / 255
        const bh = Math.max(2 * devicePixelRatio, v * h)
        g.globalAlpha = 0.35 + v * 0.65
        g.fillRect(i * (bw + gap), h - bh, bw, bh)
      }
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [video, playing])

  return <canvas ref={canvas} className="visualizer" aria-hidden="true" />
}
