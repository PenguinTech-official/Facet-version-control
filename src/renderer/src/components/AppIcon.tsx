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
  // Zyvera: a folder zipped down the middle
  archiver: [
    ['4,10 40,10 48,20 96,20 96,88 4,88', '#9D174D'],
    ['4,30 96,30 96,90 4,90', '#EC4899'],
    ['4,30 50,30 50,90 4,90', '#DB2777'],
    ['44,33 50,33 50,39 44,39', '#FDF2F8'],
    ['50,41 56,41 56,47 50,47', '#FDF2F8'],
    ['44,49 50,49 50,55 44,55', '#FDF2F8'],
    ['50,57 56,57 56,63 50,63', '#FDF2F8'],
    ['44,65 50,65 50,71 44,71', '#FDF2F8'],
    ['43,73 57,73 57,87 43,87', '#FBCFE8'],
    ['48,80 52,80 52,84 48,84', '#9D174D']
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
