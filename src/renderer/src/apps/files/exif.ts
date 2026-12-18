/**
 * Reads the camera details (EXIF) of a JPEG: when it was taken, the camera, exposure and where (GPS). Only the
 * first part of the file is needed; nothing is changed.
 */

export interface PhotoInfo {
  taken?: string
  camera?: string
  lens?: string
  exposure?: string
  width?: number
  height?: number
  gps?: { lat: number; lon: number }
}

const TAGS = {
  make: 0x010f,
  model: 0x0110,
  exifIfd: 0x8769,
  gpsIfd: 0x8825,
  exposureTime: 0x829a,
  fNumber: 0x829d,
  iso: 0x8827,
  taken: 0x9003,
  focal: 0x920a,
  width: 0xa002,
  height: 0xa003,
  lensModel: 0xa434
}

type Value = string | number | number[] | undefined

export function readExif(bytes: Uint8Array): PhotoInfo | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null
  // Find the APP1 "Exif" block.
  let off = 2
  let tiff = -1
  while (off + 4 < v.byteLength) {
    if (v.getUint8(off) !== 0xff) return null
    const marker = v.getUint8(off + 1)
    const len = v.getUint16(off + 2)
    if (marker === 0xe1 && off + 10 < v.byteLength && v.getUint32(off + 4) === 0x45786966) {
      tiff = off + 10
      break
    }
    if (marker === 0xda) return null // the picture itself starts: no EXIF
    off += 2 + len
  }
  if (tiff < 0 || tiff + 8 > v.byteLength) return null
  const little = v.getUint16(tiff) === 0x4949
  const u16 = (o: number): number => v.getUint16(o, little)
  const u32 = (o: number): number => v.getUint32(o, little)
  const ok = (o: number, n = 1): boolean => o >= 0 && o + n <= v.byteLength

  const readIfd = (start: number): Map<number, Value> => {
    const out = new Map<number, Value>()
    if (!ok(start, 2)) return out
    const count = u16(start)
    for (let i = 0; i < count && i < 400; i++) {
      const e = start + 2 + i * 12
      if (!ok(e, 12)) break
      const tag = u16(e)
      const type = u16(e + 2)
      const n = u32(e + 4)
      const size = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 } as Record<number, number>)[type] ?? 0
      if (!size) continue
      const at = n * size > 4 ? tiff + u32(e + 8) : e + 8
      if (!ok(at, n * size)) continue
      if (type === 2) {
        let s = ''
        for (let k = 0; k < n; k++) {
          const c = v.getUint8(at + k)
          if (!c) break
          s += String.fromCharCode(c)
        }
        out.set(tag, s.trim())
      } else if (type === 3) out.set(tag, n === 1 ? u16(at) : Array.from({ length: Math.min(n, 8) }, (_, k) => u16(at + k * 2)))
      else if (type === 4 || type === 9) out.set(tag, u32(at))
      else if (type === 5 || type === 10) {
        const vals = Array.from({ length: Math.min(n, 4) }, (_, k) => {
          const d = u32(at + k * 8 + 4)
          return d ? u32(at + k * 8) / d : 0
        })
        out.set(tag, n === 1 ? vals[0] : vals)
      }
    }
    return out
  }

  const ifd0 = readIfd(tiff + u32(tiff + 4))
  const exifAt = ifd0.get(TAGS.exifIfd)
  const exif = typeof exifAt === 'number' ? readIfd(tiff + exifAt) : new Map<number, Value>()
  const gpsAt = ifd0.get(TAGS.gpsIfd)
  const gps = typeof gpsAt === 'number' ? readIfd(tiff + gpsAt) : new Map<number, Value>()

  const info: PhotoInfo = {}
  const taken = exif.get(TAGS.taken)
  if (typeof taken === 'string' && /^\d{4}:\d\d:\d\d \d\d:\d\d/.test(taken)) {
    const [d, t] = taken.split(' ')
    const date = new Date(`${d.replace(/:/g, '-')}T${t}`)
    if (!isNaN(date.getTime())) info.taken = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' }).format(date)
  }
  const make = ifd0.get(TAGS.make)
  const model = ifd0.get(TAGS.model)
  if (typeof model === 'string' && model) info.camera = typeof make === 'string' && make && !model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0]) ? `${make} ${model}` : model
  const lens = exif.get(TAGS.lensModel)
  if (typeof lens === 'string' && lens) info.lens = lens
  const parts: string[] = []
  const f = exif.get(TAGS.fNumber)
  if (typeof f === 'number' && f) parts.push(`f/${f.toFixed(1).replace(/\.0$/, '')}`)
  const t = exif.get(TAGS.exposureTime)
  if (typeof t === 'number' && t) parts.push(t >= 1 ? `${t.toFixed(1).replace(/\.0$/, '')} s` : `1/${Math.round(1 / t)} s`)
  const iso = exif.get(TAGS.iso)
  const isoN = Array.isArray(iso) ? iso[0] : iso
  if (typeof isoN === 'number' && isoN) parts.push(`ISO ${isoN}`)
  const focal = exif.get(TAGS.focal)
  if (typeof focal === 'number' && focal) parts.push(`${Math.round(focal)} mm`)
  if (parts.length) info.exposure = parts.join(' · ')
  const w = exif.get(TAGS.width)
  const h = exif.get(TAGS.height)
  if (typeof w === 'number' && typeof h === 'number' && w && h) {
    info.width = w
    info.height = h
  }
  // GPS: degrees, minutes, seconds, with N/S and E/W.
  const lat = gps.get(2)
  const lon = gps.get(4)
  if (Array.isArray(lat) && Array.isArray(lon) && lat.length >= 3 && lon.length >= 3) {
    const deg = (x: number[]): number => x[0] + x[1] / 60 + x[2] / 3600
    const la = deg(lat) * (gps.get(1) === 'S' ? -1 : 1)
    const lo = deg(lon) * (gps.get(3) === 'W' ? -1 : 1)
    if (la || lo) info.gps = { lat: la, lon: lo }
  }
  return Object.keys(info).length ? info : null
}
