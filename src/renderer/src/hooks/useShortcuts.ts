import { useEffect } from 'react'
import { useStore } from '../store'

type KeyHandler = (e: KeyboardEvent) => boolean

/**
 * Keys are offered to handlers from the most specific to the most general:
 * 1. moduleKeys: the focused part of an app (the visible browser tab: F12 = that page's devtools)
 * 2. appKeys: the app itself (browser: Ctrl+T, player: Space ...)
 * 3. the shortcuts every Facet app has (palette, settings, ...)
 * A handler returns true when it used the key.
 */
export const moduleKeys: { current: KeyHandler | null } = { current: null }
export const appKeys: { current: KeyHandler | null } = { current: null }

/** True when typing in a text field, where single-key shortcuts must not fire. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
}

export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Menus and dropdowns use the arrows, Enter and Esc themselves (components/Menu.tsx, Select.tsx).
      if ((e.target as HTMLElement | null)?.closest?.('.context-menu, .select-list, .select')) return
      const s = useStore.getState()
      const ctrl = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()

      // While the palette or settings are open, only their own keys apply.
      const overlay = s.paletteOpen || s.settingsOpen
      let handled = !overlay && (moduleKeys.current?.(e) || appKeys.current?.(e) || false)

      if (!handled) {
        handled = true
        // Inside the code editor Ctrl+K starts its own shortcuts (Ctrl+K Ctrl+C...); Ctrl+Shift+P still opens the palette.
        const inCode = !!(e.target as HTMLElement | null)?.closest?.('.monaco-editor')
        if (ctrl && ((key === 'k' && !inCode && !e.shiftKey) || (e.shiftKey && key === 'p'))) s.setPalette(!s.paletteOpen)
        else if (ctrl && key === ',') s.setSettingsOpen(!s.settingsOpen)
        else if (key === 'escape' && s.settingsOpen) s.setSettingsOpen(false)
        else if (ctrl && !e.shiftKey && key === 'n' && (s.launch.app === 'browser' || s.launch.app === 'files')) window.facet.openWindow()
        else if ((ctrl && e.shiftKey && key === 'i') || key === 'f12') window.facet.windowControl('toggle-devtools')
        else handled = false
      }

      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}

/** Registers the focused part's key handler (offered keys before the app's) while mounted and enabled. */
export function useModuleKeys(handler: KeyHandler, enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    const h: KeyHandler = (e) => handler(e)
    moduleKeys.current = h
    return () => {
      if (moduleKeys.current === h) moduleKeys.current = null
    }
  })
}

/** Registers the app-level key handler while the component is mounted. */
export function useAppKeys(handler: KeyHandler): void {
  useEffect(() => {
    const h: KeyHandler = (e) => handler(e)
    appKeys.current = h
    return () => {
      if (appKeys.current === h) appKeys.current = null
    }
  })
}
