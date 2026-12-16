import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** "name.ext" -> ["name", ".ext"]; keeps double extensions together ("x.tar.gz", "x.7z.001"). */
function splitExt(name: string): [string, string] {
  const m = /(\.tar\.[a-z0-9]+|\.[a-z0-9]+\.\d{3}|\.[^.]+)$/i.exec(name)
  return m && m.index > 0 ? [name.slice(0, m.index), m[0]] : [name, '']
}

/** "name (2).ext" if "name.ext" is taken. */
export function uniqueName(name: string, taken: (name: string) => boolean): string {
  if (!taken(name)) return name
  const [stem, ext] = splitExt(name)
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`
    if (!taken(n)) return n
  }
}

/** A free path for "name" in dir: "name (2).ext" if "name.ext" is taken. */
export function uniqueTarget(dir: string, name: string): string {
  return join(dir, uniqueName(name, (n) => existsSync(join(dir, n))))
}

/** File names can't contain these on Windows; also blocks path tricks like "..\\x". */
export function validName(name: unknown): name is string {
  return typeof name === 'string' && name.trim().length > 0 && name.length < 255 && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && name !== '.' && name !== '..' && !/[. ]$/.test(name)
}
