import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app, type WebContents } from 'electron'
import type { CreateOptions } from '@shared/archive'
import { startJob } from './jobs'

/**
 * RAR archives are made by WinRAR's own console tool, Rar.exe (RAR is a closed format: 7-Zip and every other free
 * tool can only read it). Zyvera offers RAR only when WinRAR is installed, and finds it the way its installer
 * registers it, then in the usual folders.
 */

let found: Promise<string | null> | null = null

function regValue(key: string, name: string): Promise<string | null> {
  return new Promise((done) =>
    execFile('reg.exe', ['query', key, '/v', name], { windowsHide: true }, (err, out) => done(err ? null : (/REG_SZ\s+(.+)$/m.exec(out)?.[1]?.trim() ?? null)))
  )
}

async function find(): Promise<string | null> {
  if (process.platform !== 'win32') return null
  // Development only: a Rar.exe to test with (WinRAR itself is checked below).
  if (!app.isPackaged && process.env.FACET_RAR && existsSync(process.env.FACET_RAR)) return process.env.FACET_RAR
  const dirs: string[] = []
  for (const key of ['HKLM\\SOFTWARE\\WinRAR', 'HKLM\\SOFTWARE\\WOW6432Node\\WinRAR', 'HKCU\\SOFTWARE\\WinRAR']) {
    for (const name of ['exe64', 'exe32']) {
      const exe = await regValue(key, name)
      if (exe) dirs.push(dirname(exe))
    }
  }
  for (const env of ['ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)']) {
    const p = process.env[env]
    if (p) dirs.push(join(p, 'WinRAR'))
  }
  for (const d of dirs) {
    const exe = join(d, 'Rar.exe')
    if (existsSync(exe)) return exe
  }
  return null
}

/** Rar.exe, or null when WinRAR isn't installed. Looked up again when `fresh` (the user may install it meanwhile). */
export function findRar(fresh = false): Promise<string | null> {
  if (!found || fresh) found = find()
  return found
}

/** 7-Zip's levels (0, 1, 3, 5, 7, 9) as RAR's -m0 … -m5. */
const RAR_LEVEL: Record<number, number> = { 0: 0, 1: 1, 3: 2, 5: 3, 7: 4, 9: 5 }

/** Removes a new RAR and its parts (x.part1.rar, x.part2.rar, ...) after a failure or cancel. */
async function removeRar(out: string): Promise<void> {
  await rm(out, { force: true }).catch(() => undefined)
  const stem = basename(out, '.rar').toLowerCase()
  for (const n of await readdir(dirname(out)).catch(() => [] as string[])) {
    if (new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.part\\d+\\.rar$`, 'i').test(n)) await rm(join(dirname(out), n), { force: true }).catch(() => undefined)
  }
}

/** The arguments for Rar.exe (exported for tests). */
export function rarArgs(out: string, sources: string[], opts: CreateOptions): string[] {
  const args = ['a', '-ep1', '-y', `-m${RAR_LEVEL[opts.level] ?? 3}`, '-idc']
  const r = opts.rar ?? {}
  args.push(r.rar4 ? '-ma4' : '-ma5')
  if (r.recovery) args.push('-rr5%')
  if (r.solid) args.push('-s')
  if (r.lock) args.push('-k')
  if (opts.password) args.push(`${opts.encryptNames ? '-hp' : '-p'}${opts.password}`)
  if (opts.volumeSize && opts.volumeSize > 0) args.push(`-v${Math.max(64 * 1024, Math.floor(opts.volumeSize))}b`)
  return [...args, '--', out, ...sources]
}

/** Makes `out` (a .rar) from files and folders, as a job with progress; resolves to the first file made. */
export async function createRar(sender: WebContents, rar: string, out: string, sources: string[], opts: CreateOptions): Promise<string> {
  const job = startJob(sender, 'archive', `Compressing ${basename(out)}`, { unit: 'percent', canPause: false })
  job.progress({ total: 100 })
  try {
    await new Promise<void>((done, failed) => {
      const p = spawn(rar, rarArgs(out, sources, opts), { windowsHide: true, cwd: dirname(out) })
      job.onCancel = () => p.kill()
      let err = ''
      let tail = ''
      const onOut = (b: Buffer): void => {
        // Rar prints "  42%" again and again (with backspaces): the last number is the progress.
        tail = (tail + b.toString('utf8')).slice(-400)
        const all = [...tail.matchAll(/(\d{1,3})%/g)]
        const pct = all.length ? Number(all[all.length - 1][1]) : NaN
        if (pct >= 0 && pct <= 100) job.progress({ done: pct })
      }
      p.stdout.on('data', onOut)
      p.stderr.on('data', (b: Buffer) => (err = (err + b.toString('utf8')).slice(-4000)))
      p.on('error', failed)
      p.on('close', (code) => {
        if (job.isCancelled) return failed(new Error('Cancelled.'))
        // 0 = done, 1 = done with warnings (a locked file was skipped); the rest are errors.
        if (code === 0 || code === 1) return done()
        const line = err.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop()
        const known: Record<number, string> = {
          3: 'A file is damaged.',
          5: "Couldn't write the archive. Is the disk full or the folder read-only?",
          6: "Couldn't open a file. It may be in use by another program.",
          7: 'WinRAR rejected the options.',
          8: 'Not enough memory.',
          9: "Couldn't create the archive here.",
          10: 'No files to add.',
          11: 'Wrong password.'
        }
        failed(new Error(known[code ?? -1] ?? line ?? `WinRAR stopped (code ${code}).`))
      })
    })
    job.finish()
  } catch (err) {
    job.fail(err)
    await removeRar(out)
    throw err
  }
  // Split archives are x.part1.rar, x.part2.rar, ...
  const part1 = join(dirname(out), `${basename(out, '.rar')}.part1.rar`)
  return existsSync(part1) ? part1 : out
}
