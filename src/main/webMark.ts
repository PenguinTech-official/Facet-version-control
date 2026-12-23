import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Windows marks files from the internet (a small "Zone.Identifier" stream beside the file), and SmartScreen, Office's
 * Protected View and others go by it. Files taken out of a marked archive, and mail attachments, get the mark too:
 * otherwise a program inside a downloaded ZIP would start without Windows asking.
 */

const stream = (p: string): string => `${p}:Zone.Identifier`

/** For things that came straight from the internet, such as attachments. */
export const INTERNET = '[ZoneTransfer]\r\nZoneId=3\r\n'

/** A file's mark, when it says "internet" or "restricted"; null for the PC's own files. */
export async function markOf(path: string): Promise<string | null> {
  if (process.platform !== 'win32') return null
  try {
    const text = await readFile(stream(path), 'utf8')
    return /ZoneId=[34]\b/.test(text) ? text.slice(0, 4096) : null
  } catch {
    return null
  }
}

/** Marks a file, keeping its dates (writing a stream counts as a change). Drives without streams (FAT) are skipped. */
export async function putMark(path: string, mark: string): Promise<void> {
  if (process.platform !== 'win32') return
  try {
    const s = await stat(path)
    await writeFile(stream(path), mark)
    await utimes(path, s.atime, s.mtime)
  } catch {
    /* a drive that can't hold marks, or a read-only file */
  }
}

/** Marks a file, or every file in a folder. */
export async function markTree(path: string, mark: string): Promise<void> {
  const files: string[] = []
  const queue = [path]
  while (queue.length) {
    const p = queue.pop()!
    const s = await stat(p).catch(() => null)
    if (!s) continue
    if (!s.isDirectory()) {
      files.push(p)
      continue
    }
    for (const e of await readdir(p, { withFileTypes: true }).catch(() => [])) {
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) queue.push(join(p, e.name))
      else files.push(join(p, e.name))
    }
  }
  for (let i = 0; i < files.length; i += 64) await Promise.all(files.slice(i, i + 64).map((f) => putMark(f, mark)))
}
