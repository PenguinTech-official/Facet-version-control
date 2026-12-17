import type { AppId } from '@shared/types'

/** The app icons, drawn inline (same shapes as resources/icons/*.svg). */
const SHAPES: Record<AppId, [string, string][]> = {
  browser: [
    ['50,50 50,0 93.3,25', '#8B7BFF'],
    ['50,50 93.3,25 93.3,75', '#22D3EE'],
    ['50,50 93.3,75 50,100', '#0EA5E9'],
    ['50,50 50,100 6.7,75', '#4F46E5'],
    ['50,50 6.7,75 6.7,25', '#6D5BFF'],
    ['50,50 6.7,25 50,0', '#A855F7']
  ],
  player: [
    ['22,8 98,50 49,50', '#67E8F9'],
    ['98,50 22,92 49,50', '#0891B2'],
    ['22,92 22,8 49,50', '#22D3EE']
  ],
  editor: [
    ['4,50 40,14 53,27 31,50', '#38BDF8'],
    ['4,50 31,50 53,73 40,86', '#0369A1'],
    ['96,50 60,14 47,27 69,50', '#7DD3FC'],
    ['96,50 69,50 47,73 60,86', '#0EA5E9']
  ],
  files: [
    ['2,14 38,14 50,26 98,26 98,90 2,90', '#B45309'],
    ['2,36 98,36 2,90', '#FBBF24'],
    ['98,36 98,90 2,90', '#F59E0B']
  ],
  // Lumora: mountains and a sun
  images: [
    ['2,88 36,30 70,88', '#10B981'],
    ['36,30 70,88 46,88', '#047857'],
    ['50,88 74,50 98,88', '#6EE7B7'],
    ['78,8 92,22 78,36 64,22', '#A7F3D0']
  ],
  // Docura: a page with a folded corner
  pdf: [
    ['14,2 64,2 86,24 86,98 14,98', '#F43F5E'],
    ['14,98 86,98 86,50', '#BE123C'],
    ['64,2 86,24 64,24', '#FDA4AF']
  ],
  // Sonora: a music note
  music: [
    ['16,74 40,60 56,78 32,92', '#FB923C'],
    ['46,10 58,10 58,76 46,66', '#EA580C'],
    ['58,10 88,28 88,46 58,28', '#FDBA74']
  ],
  // Elaris: an envelope
  mail: [
    ['6,22 94,22 94,80 6,80', '#6366F1'],
    ['6,80 50,48 94,80', '#4338CA'],
    ['6,22 94,22 50,58', '#A5B4FC']
  ],
  // Facet (the Hub): a cut gem
  hub: [
    ['4,38 30,14 40,38', '#A855F7'],
    ['30,14 70,14 60,38 40,38', '#C4B5FD'],
    ['70,14 96,38 60,38', '#22D3EE'],
    ['4,38 40,38 50,94', '#6D5BFF'],
    ['40,38 60,38 50,94', '#8B7BFF'],
    ['60,38 96,38 50,94', '#0EA5E9']
  ],
  // Zyvera: a closed box
  archiver: [
    ['6,28 50,8 94,28 50,48', '#F9A8D4'],
    ['6,28 50,48 50,96 6,76', '#EC4899'],
    ['94,28 50,48 50,96 94,76', '#BE185D']
  ]
}

/** `tile` draws the dark rounded square behind the shape, like the real app icon. */
export function AppIcon({ app, size = 20, tile = false, className }: { app: AppId; size?: number; tile?: boolean; className?: string }) {
  const shapes = SHAPES[app].map(([points, fill]) => <polygon key={points} points={points} fill={fill} />)
  if (!tile) {
    return (
      <svg width={size} height={size} viewBox="0 0 100 100" className={className} aria-hidden="true">
        {shapes}
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="-30 -30 160 160" className={className} aria-hidden="true">
      <rect x="-27" y="-27" width="154" height="154" rx="36" fill="#12122A" />
      <g transform="translate(10 10) scale(0.8)">{shapes}</g>
    </svg>
  )
}
