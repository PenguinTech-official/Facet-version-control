import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, shell, webContents, type WebContents } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BROWSER_IPC, type PageTool } from '@shared/browser'
import { READER } from './reader'
import { showOriginal, translatePage } from './translate'

/** The "⋯" menu's tools for the page in a tab. Each answers '' or, in words, why it couldn't. */

const PIP = `(async () => {
  if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return 'off' }
  const size = (v) => { const r = v.getBoundingClientRect(); return r.width * r.height }
  const all = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 && v.videoWidth > 0)
  const v = all.sort((a, b) => Number(b.paused) * -1 - Number(a.paused) * -1 || size(b) - size(a))[0]
  if (!v) return 'none'
  v.disablePictureInPicture = false
  await v.requestPictureInPicture()
  return 'on'
})()`

async function pictureInPicture(wc: WebContents): Promise<string> {
  let failed = false
  for (const f of wc.mainFrame.framesInSubtree) {
    try {
      const r = (await f.executeJavaScript(PIP, true)) as string
      if (r !== 'none') return ''
    } catch {
      failed = true
    }
  }
  return failed ? "This site's video can't leave the page." : 'There is no video on this page. Start it first if it has not loaded yet.'
}

/** The page's title as a file name. */
const nameOf = (wc: WebContents): string => (wc.getTitle() || 'page').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'page'

/** What you see of the page: on the clipboard, and as a file in Pictures\Auralis. */
async function screenshot(wc: WebContents): Promise<string> {
  const image = await wc.capturePage()
  if (image.isEmpty()) return "This page couldn't be captured."
  const png = image.toPNG()
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
  const dir = join(app.getPath('pictures'), 'Auralis')
  const now = new Date()
  const when = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 23).replace('T', ' ').replace(/:/g, '.')
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${nameOf(wc)} ${when}.png`), png, { flag: 'wx' })
  } catch {
    return "The screenshot is on the clipboard, but it couldn't be saved in your Pictures folder."
  }
  return ''
}

async function savePdf(wc: WebContents, owner: BrowserWindow | null): Promise<string> {
  const opts = { title: 'Save as PDF', defaultPath: join(app.getPath('documents'), `${nameOf(wc)}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] }
  const to = await (owner ? dialog.showSaveDialog(owner, opts) : dialog.showSaveDialog(opts))
  if (to.canceled || !to.filePath) return ''
  const pdf = await wc.printToPDF({ printBackground: true, preferCSSPageSize: true })
  try {
    await writeFile(to.filePath, pdf)
  } catch {
    return "The PDF couldn't be saved there. The file may be open in another app."
  }
  shell.showItemInFolder(to.filePath)
  return ''
}

const print = (wc: WebContents): Promise<string> =>
  new Promise((done) => wc.print({ printBackground: true }, (ok, why) => done(ok || /cancel/i.test(why) ? '' : `Windows couldn't print this page (${why}).`)))

/** Its own world: the page's scripts can't see or change how the text is picked. */
const reader = async (wc: WebContents): Promise<string> => {
  if ((await wc.executeJavaScriptInIsolatedWorld(998, [{ code: READER }])) === 'none') return 'There is no article on this page to show.'
  wc.focus() // the keys (Esc, Page Down) go to the page, not to the menu it was chosen from
  return ''
}

export function setupPageTools(isPage: (wc: WebContents) => boolean): void {
  ipcMain.handle(BROWSER_IPC.pageTool, async (e, id: unknown, tool: PageTool) => {
    const wc = typeof id === 'number' ? webContents.fromId(id) : undefined
    if (!wc || wc.isDestroyed() || wc.hostWebContents !== e.sender || !isPage(wc)) return ''
    try {
      if (tool === 'print') return await print(wc)
      if (tool === 'pdf') return await savePdf(wc, BrowserWindow.fromWebContents(e.sender))
      if (tool === 'pip') return await pictureInPicture(wc)
      if (tool === 'reader') return await reader(wc)
      if (tool === 'screenshot') return await screenshot(wc)
      if (tool === 'translate') return await translatePage(wc, app.getLocale())
      if (tool === 'original') await showOriginal(wc)
    } catch (err) {
      console.error('[page tool]', tool, err)
      return "That didn't work on this page."
    }
    return ''
  })
}
