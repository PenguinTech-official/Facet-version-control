import { ipcRenderer } from 'electron'

/**
 * Two fingers sideways on the touchpad: back and forward, as in other browsers. Only when the page has no use for the
 * movement itself: nothing under the pointer scrolls that way, and the page didn't handle it (a map, a drawing).
 * Two fingers apart: zoom. It arrives as Ctrl + wheel in small steps.
 */
if (window === window.top) {
  const ENOUGH = 280 // how far to swipe, in pixels
  let moved = 0
  let count = 0
  let state: 'idle' | 'swiping' | 'ignored' = 'idle'
  let end: ReturnType<typeof setTimeout> | undefined
  const tell = (v: { amount: number; go?: 'back' | 'forward' }): void => ipcRenderer.send('auralis:swipe', v)

  /** Can something here still scroll this way (dir: 1 = to the right)? */
  const scrolls = (e: WheelEvent, dir: number): boolean => {
    for (const el of e.composedPath()) {
      if (!(el instanceof Element)) continue
      const css = getComputedStyle(el)
      const root = el === document.scrollingElement || el === document.body
      // The site asks for no such gestures here.
      if (css.overscrollBehaviorX !== 'auto' && (root || el === document.documentElement || /auto|scroll/.test(css.overflowX))) return true
      if (el.scrollWidth <= el.clientWidth + 1 || (!root && !/auto|scroll/.test(css.overflowX)) || (root && css.overflowX === 'hidden')) continue
      const at = Math.abs(el.scrollLeft)
      const room = el.scrollWidth - el.clientWidth - at
      const rtl = css.direction === 'rtl'
      if ((dir > 0) !== rtl ? room > 1 : at > 1) return true
    }
    return false
  }
  const over = (): void => {
    if (state === 'swiping') tell({ amount: 0 })
    state = 'idle'
    moved = count = 0
  }

  window.addEventListener(
    'wheel',
    (e) => {
      if (!e.isTrusted) return
      if (e.ctrlKey) {
        if (!e.defaultPrevented) ipcRenderer.send('auralis:pinch', e.deltaY)
        return
      }
      clearTimeout(end)
      end = setTimeout(over, 140) // the fingers left the pad (and what rolls on after them has stopped)
      if (state === 'ignored') return
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.5
      if (state === 'idle') {
        // Shift + a mouse wheel also moves sideways, and so does a wheel that tilts: in big steps.
        const mouse = e.shiftKey || e.deltaMode !== 0 || Math.abs(e.deltaX) >= 100
        if (!sideways || mouse || e.defaultPrevented || scrolls(e, Math.sign(e.deltaX))) {
          state = 'ignored'
          return
        }
        state = 'swiping'
      }
      if (e.defaultPrevented) {
        tell({ amount: 0 })
        state = 'ignored'
        return
      }
      moved += e.deltaX
      count++
      const amount = Math.max(-1, Math.min(1, moved / ENOUGH))
      if (Math.abs(amount) === 1 && count > 3) {
        tell({ amount, go: amount < 0 ? 'back' : 'forward' })
        state = 'ignored' // one swipe, one page
      } else tell({ amount })
    },
    { passive: true }
  )
}
