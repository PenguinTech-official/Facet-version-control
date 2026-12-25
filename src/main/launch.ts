import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { toAppId, type AppId } from '@shared/types'

export interface ParsedArgs {
  app: AppId | null
  files: string[]
  /** A sign-in Netrix hands to Auralis (see browser/signIn.ts). */
  signIn?: string
}

/**
 * Reads `--app=<id>` (or `--app <id>`) and any file paths or web links from a command line.
 * In development the FACET_APP environment variable also works.
 */
export function parseArgs(argv: string[], cwd: string = process.cwd()): ParsedArgs {
  let app: AppId | null = null
  const files: string[] = []
  let signIn: string | undefined

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--app=')) {
      app = toAppId(arg.slice('--app='.length)) ?? app
    } else if (arg === '--app' && toAppId(argv[i + 1])) {
      app = toAppId(argv[++i])
    } else if (/^https?:\/\/\S+$/i.test(arg)) {
      files.push(arg) // a web link, for the browser
    } else if (/^facet-auralis:/i.test(arg)) {
      if (arg.length < 512) signIn = arg
    } else if (/^mailto:\S*$/i.test(arg)) {
      files.push(arg) // an e-mail link, for Elaris
    } else if (!arg.startsWith('-')) {
      const full = resolve(cwd, arg)
      try {
        const st = statSync(full)
        // Files for the player/editor; folders for the file explorer.
        if ((st.isFile() || st.isDirectory()) && full !== process.execPath && full !== resolve(process.cwd())) files.push(full)
      } catch {
        /* not a path: ignore */
      }
    }
  }

  if (!app) app = toAppId(process.env.FACET_APP)
  return { app, files, signIn }
}
