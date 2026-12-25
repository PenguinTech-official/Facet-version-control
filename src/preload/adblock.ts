import { ipcRenderer, webFrame } from 'electron'
import { needsEarlyScripts } from '@shared/earlyScripts'

/**
 * YouTube reads its list of ads in its very first script. The ad blocker's own scripts must be there before that, or the
 * player waits for ads that never come. So on such sites the page waits a moment for them; everywhere else they come later.
 */
if (window === window.top && needsEarlyScripts(location.href)) {
  const scripts = ipcRenderer.sendSync('auralis:page-scripts', location.href) as string[]
  for (const s of scripts) void webFrame.executeJavaScript(s).catch(() => undefined)
}
