import { execFile } from 'node:child_process'
import { app } from 'electron'

/**
 * "Open folders in Vexa": makes Vexa the default action for folders and drives (double-click on the desktop, a
 * folder opened from another app). Windows has no default file manager setting; file managers do this by making
 * their own verb the default of Directory and Drive, for this Windows account only. Special folders (Control Panel,
 * Recycle Bin) and Win+E stay with Explorer. The registry is the only record, so nothing can drift out of step.
 */

const VERB = 'FacetFiles'
const KEYS = ['Directory', 'Drive'] as const

/** Where it's written. A dev build can try it on a scratch key (FACET_DEV_CLASSES) instead of the real one. */
function classesRoot(): string | null {
  if (app.isPackaged) return 'HKCU\\Software\\Classes'
  return process.env.FACET_DEV_CLASSES || null
}

function reg(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) => execFile('reg.exe', args, { windowsHide: true, timeout: 10_000 }, (err, out) => done({ ok: !err, out: String(out) })))
}

async function defaultVerb(root: string, key: string): Promise<string | null> {
  const r = await reg(['query', `${root}\\${key}\\shell`, '/ve'])
  return r.ok ? (/REG_SZ\s+(.*)$/m.exec(r.out)?.[1]?.trim() ?? null) : null
}

export interface DefaultFoldersState {
  /** Folders and drives open in Vexa. */
  on: boolean
  /** It can be changed here (the installed app; a dev build only with FACET_DEV_CLASSES). */
  available: boolean
}

export async function defaultFoldersState(): Promise<DefaultFoldersState> {
  const root = classesRoot()
  if (!root) return { on: false, available: false }
  const verbs = await Promise.all(KEYS.map((k) => defaultVerb(root, k)))
  return { on: verbs.every((v) => v === VERB), available: true }
}

export async function setDefaultFolders(on: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const root = classesRoot()
  if (!root) return { ok: false, error: 'This works in the installed app.' }
  for (const key of KEYS) {
    const shell = `${root}\\${key}\\shell`
    if (on) {
      // The verb itself (the installer adds it too; written again so it always points at this copy of Facet).
      const exe = process.execPath
      const arg = '%1'
      const steps = [
        ['add', `${shell}\\${VERB}`, '/ve', '/d', 'Open in Vexa', '/f'],
        ['add', `${shell}\\${VERB}\\command`, '/ve', '/d', `"${exe}" --app=files "${arg}"`, '/f'],
        ['add', shell, '/ve', '/d', VERB, '/f']
      ]
      for (const s of steps) if (!(await reg(s)).ok) return { ok: false, error: "Windows didn't allow the change." }
    } else if ((await defaultVerb(root, key)) === VERB) {
      // Only take back what Vexa set: another app's choice is left alone.
      if (!(await reg(['delete', shell, '/ve', '/f'])).ok) return { ok: false, error: "Windows didn't allow the change." }
    }
  }
  return { ok: true }
}
