// Fetches Tor's official Expert Bundle for Windows into vendor/tor (shipped as resources/tor by electron-builder).
// The version and SHA-256 are pinned: the hash comes from Tor's sha256sums-signed-build.txt for this release, whose
// signature (Tor Browser Developers, EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87 9329 8290) was checked when pinning.
// To update: change VERSION and SHA256 to the new release's values, after checking that file's signature again.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const VERSION = '16.0.4'
const SHA256 = 'a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9'
const URL = `https://dist.torproject.org/torbrowser/${VERSION}/tor-expert-bundle-windows-x86_64-${VERSION}.tar.gz`

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'vendor', 'tor')
const stamp = join(out, 'VERSION')

if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === SHA256 && existsSync(join(out, 'tor.exe'))) {
  console.log(`tor ${VERSION}: already in vendor/tor`)
  process.exit(0)
}

console.log(`tor ${VERSION}: downloading ${URL}`)
const res = await fetch(URL)
if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`)
const gz = Buffer.from(await res.arrayBuffer())
const got = createHash('sha256').update(gz).digest('hex')
if (got !== SHA256) throw new Error(`tor bundle checksum mismatch: expected ${SHA256}, got ${got}`)

// Unpack only what Auralis needs: tor.exe and the licences. (A tar file: 512-byte headers, each followed by its data.)
const tar = gunzipSync(gz)
const wanted = (name) => name === 'tor/tor.exe' || /^docs\/(tor|openssl|libevent|zlib)\.txt$/.test(name)
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'docs'), { recursive: true })
let found = 0
for (let off = 0; off + 512 <= tar.length; ) {
  const head = tar.subarray(off, off + 512)
  if (head.every((b) => b === 0)) break
  const field = (a, b) => head.subarray(a, b).toString('latin1').replace(/\0.*$/s, '')
  const prefix = field(345, 500)
  const name = (prefix ? `${prefix}/` : '') + field(0, 100)
  const size = parseInt(field(124, 136).trim() || '0', 8)
  const type = field(156, 157)
  const data = tar.subarray(off + 512, off + 512 + size)
  if ((type === '0' || type === '') && wanted(name)) {
    writeFileSync(join(out, name === 'tor/tor.exe' ? 'tor.exe' : name), data)
    found++
  }
  off += 512 + Math.ceil(size / 512) * 512
}
if (!existsSync(join(out, 'tor.exe'))) throw new Error('tor.exe not found in the bundle')
writeFileSync(stamp, SHA256 + '\n')
console.log(`tor ${VERSION}: ${found} files in vendor/tor`)
