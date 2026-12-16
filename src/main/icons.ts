import { app } from 'electron'
import { join } from 'node:path'
import type { AppId } from '@shared/types'

/** Where the app icons live: next to the app when installed, in resources/ during development. */
export function iconsDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icons') : join(app.getAppPath(), 'resources', 'icons')
}

export const iconFile = (id: AppId, ext: 'png' | 'ico'): string => join(iconsDir(), `${id}.${ext}`)
