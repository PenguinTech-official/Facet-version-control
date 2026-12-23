// Renders every resources/icons/*.svg to a 512px .png and a multi-size .ico next to it.
// Run with: npm run icons (or npm run icons -- hub for one)
const { app, BrowserWindow } = require('electron')
const { existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const dir = join(__dirname, '..', 'resources', 'icons')
const SIZE = 512

/** An .ico file can hold PNG images directly; this writes the header and directory by hand. */
function buildIco(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(pngs.length, 4)
  let offset = header.length
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + i * 16
    header.writeUInt8(size >= 256 ? 0 : size, e)
    header.writeUInt8(size >= 256 ? 0 : size, e + 1)
    header.writeUInt16LE(1, e + 4)
    header.writeUInt16LE(32, e + 6)
    header.writeUInt32LE(data.length, e + 8)
    header.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([header, ...pngs.map((p) => p.data)])
}

async function render(win, file) {
  const svg = readFileSync(file, 'utf8').replace('<svg ', `<svg width="${SIZE}" height="${SIZE}" `)
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`))
  await new Promise((r) => setTimeout(r, 250))
  const image = await win.capturePage()
  return image.getSize().width === SIZE ? image : image.resize({ width: SIZE, height: SIZE, quality: 'best' })
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: SIZE, height: SIZE, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } })
  // `npm run icons -- hub` renders only the icons named; with no names, all of them.
  const only = process.argv.slice(2).filter((a) => !a.startsWith('-') && !a.endsWith('.cjs') && !a.endsWith('.js') && !/[\\/]/.test(a))
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.svg') && !f.endsWith('-small.svg') && (!only.length || only.includes(f.replace(/\.svg$/, ''))))) {
    const image = await render(win, join(dir, file))
    // "name-small.svg": a simpler drawing for the small sizes, where fine lines blur.
    const smallFile = join(dir, file.replace('.svg', '-small.svg'))
    const small = existsSync(smallFile) ? await render(win, smallFile) : image
    const base = join(dir, file.replace(/\.svg$/, ''))
    writeFileSync(base + '.png', image.toPNG())
    const pngs = [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: (size <= 32 ? small : image).resize({ width: size, height: size, quality: 'best' }).toPNG() }))
    writeFileSync(base + '.ico', buildIco(pngs))
    console.log('Wrote', base + '.png/.ico')
  }
  app.quit()
})
