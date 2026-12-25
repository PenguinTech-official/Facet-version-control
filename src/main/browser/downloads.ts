import { app, BrowserWindow, shell, type DownloadItem as ElectronDownload, type Session } from 'electron'
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DownloadAction, DownloadItem } from '@shared/browser'

/** Downloads go straight to the Downloads folder, like other modern browsers. Progress is shown in every window. */

const items = new Map<string, { item: ElectronDownload; info: DownloadItem }>()
let counter = 0

function uniquePath(dir: string, name: string): string {
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 200) || 'download'
  const ext = extname(safe)
  const stem = safe.slice(0, safe.length - ext.length)
  let candidate = join(dir, safe)
  for (let i = 1; existsSync(candidate) || [...items.values()].some((d) => d.info.path === candidate); i++) {
    candidate = join(dir, `${stem} (${i})${ext}`)
  }
  return candidate
}

function broadcast(info: DownloadItem): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('browser:download-updated', info)
}

export function attachDownloads(ses: Session, isPrivate: boolean): void {
  ses.on('will-download', (_event, item) => {
    const id = `d${++counter}`
    const path = uniquePath(app.getPath('downloads'), item.getFilename())
    item.setSavePath(path)
    const info: DownloadItem = {
      id,
      filename: basename(path),
      path,
      url: item.getURL(),
      received: 0,
      total: item.getTotalBytes(),
      state: 'progressing',
      started: Date.now(),
      private: isPrivate
    }
    items.set(id, { item, info })
    broadcast(info)

    let last = 0
    item.on('updated', (_e, state) => {
      info.received = item.getReceivedBytes()
      info.total = item.getTotalBytes()
      info.state = item.isPaused() ? 'paused' : state === 'interrupted' ? 'interrupted' : 'progressing'
      const now = Date.now()
      if (now - last > 250) {
        last = now
        broadcast({ ...info })
      }
    })
    item.once('done', (_e, state) => {
      info.received = item.getReceivedBytes()
      info.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
      broadcast({ ...info })
    })
  })
}

export function listDownloads(): DownloadItem[] {
  return [...items.values()].map((d) => ({ ...d.info })).reverse()
}

export function downloadAction(id: unknown, action: DownloadAction): void {
  if (typeof id !== 'string') return
  const entry = items.get(id)
  if (!entry) return
  const { item, info } = entry
  switch (action) {
    case 'cancel':
      if (info.state === 'progressing' || info.state === 'paused') item.cancel()
      break
    case 'pause':
      if (item.canResume() || info.state === 'progressing') item.pause()
      break
    case 'resume':
      if (item.canResume()) item.resume()
      break
    case 'open':
      if (info.state === 'completed') shell.openPath(info.path)
      break
    case 'show':
      if (existsSync(info.path)) shell.showItemInFolder(info.path)
      break
    case 'remove':
      if (info.state === 'progressing' || info.state === 'paused') item.cancel()
      items.delete(id)
      for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('browser:download-updated', { ...info, state: 'removed' })
      break
  }
}
