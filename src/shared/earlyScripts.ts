// On its own: a preload script must be one file, and sharing browser.ts with the window's would split both.
/** Sites whose first script already deals with ads: the ad blocker's scripts must run before it. */
export function needsEarlyScripts(url: string): boolean {
  try {
    return /(^|\.)youtube(-nocookie)?\.com$/.test(new URL(url).hostname)
  } catch {
    return false
  }
}
