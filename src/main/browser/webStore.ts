import { app, type Session } from 'electron'
import { createHash, verify } from 'node:crypto'

/**
 * Extensions from the Chrome Web Store, fetched the way Chrome does. Nothing is taken on trust: the file must match the
 * fingerprint Google gives, and be signed with the key that the extension's id is made from.
 */

const UPDATES = 'https://clients2.google.com/service/update2/crx'
const MAX_SIZE = 200e6

export interface StoreFile {
  version: string
  bytes: Buffer
  /** The extension's public key: with it in its manifest it keeps the id it has in the store. */
  key: string
}

/** Chrome's way to write an id: sixteen bytes as the letters a to p. */
const idOf = (hash: Buffer): string => [...hash.subarray(0, 16).toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')

/** The length-delimited fields of a protobuf message: all a .crx header has. */
function fields(b: Buffer): { no: number; data: Buffer }[] {
  const out: { no: number; data: Buffer }[] = []
  let at = 0
  const number = (): number => {
    let n = 0
    for (let shift = 1; ; shift *= 128) {
      if (at >= b.length || shift > 2 ** 35) throw new Error('The file is damaged')
      const c = b[at++]
      n += (c & 127) * shift
      if (c < 128) return n
    }
  }
  while (at < b.length) {
    const tag = number()
    if (tag % 8 !== 2) throw new Error('The file is damaged')
    const size = number()
    if (at + size > b.length) throw new Error('The file is damaged')
    out.push({ no: Math.floor(tag / 8), data: b.subarray(at, at + size) })
    at += size
  }
  return out
}

/** Checks the signature of a .crx (version 3) and that it belongs to this id. Answers with its public key. */
export function checkCrx(bytes: Buffer, id: string): string {
  if (bytes.length < 12 || bytes.subarray(0, 4).toString('latin1') !== 'Cr24' || bytes.readUInt32LE(4) !== 3) throw new Error("The file isn't an extension")
  const end = 12 + bytes.readUInt32LE(8)
  if (end >= bytes.length) throw new Error('The file is damaged')
  const header = fields(bytes.subarray(12, end))
  const signed = header.find((f) => f.no === 10000)?.data
  const crxId = signed && fields(signed).find((f) => f.no === 1)?.data
  if (!signed || !crxId || crxId.length !== 16 || idOf(crxId) !== id) throw new Error("The file is another extension's")
  const size = Buffer.alloc(4)
  size.writeUInt32LE(signed.length)
  const content = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'latin1'), size, signed, bytes.subarray(end)])
  // 2: RSA signatures, 3: ECDSA ones. The extension's own key is the one its id comes from.
  for (const proof of header.filter((f) => f.no === 2 || f.no === 3)) {
    const parts = fields(proof.data)
    const key = parts.find((f) => f.no === 1)?.data
    const signature = parts.find((f) => f.no === 2)?.data
    if (!key || !signature || idOf(createHash('sha256').update(key).digest()) !== id) continue
    if (verify('sha256', content, { key, format: 'der', type: 'spki' }, signature)) return key.toString('base64')
    break
  }
  throw new Error("The file's signature is wrong")
}

/** The newest version of an extension. null: `than` is the newest. */
export async function fetchFromStore(ses: Session, id: string, than?: string): Promise<StoreFile | null> {
  const ask = new URLSearchParams({
    response: 'updatecheck',
    prodversion: process.versions.chrome,
    lang: app.getLocale(),
    acceptformat: 'crx3',
    x: new URLSearchParams({ id, v: than ?? '0.0.0.0' }).toString() + '&uc'
  })
  const res = await ses.fetch(`${UPDATES}?${ask}`, { credentials: 'omit', signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`The Web Store answered ${res.status}`)
  const check = /<updatecheck\s([^>]*)>/.exec(await res.text())?.[1] ?? ''
  const get = (name: string): string => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(check)?.[1].replace(/&amp;/g, '&') ?? ''
  if (get('status') === 'noupdate' && than) return null
  const version = get('version')
  const from = get('codebase')
  const hash = get('hash_sha256').toLowerCase()
  if (get('status') !== 'ok' || !version || !/^[0-9a-f]{64}$/.test(hash)) throw new Error("The Web Store doesn't offer it for this browser")
  if (version === than) return null
  const u = new URL(from)
  if (u.protocol !== 'https:' || !/(^|\.)(google|googleusercontent)\.com$/.test(u.hostname)) throw new Error('The Web Store gave an unexpected address')
  if (Number(get('size')) > MAX_SIZE) throw new Error('It is too big')
  const file = await ses.fetch(from, { credentials: 'omit', signal: AbortSignal.timeout(300_000) })
  if (!file.ok) throw new Error(`The Web Store answered ${file.status}`)
  if (Number(file.headers.get('content-length')) > MAX_SIZE) throw new Error('It is too big')
  const bytes = Buffer.from(await file.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error("The download doesn't match Google's fingerprint")
  return { version, bytes, key: checkCrx(bytes, id) }
}
