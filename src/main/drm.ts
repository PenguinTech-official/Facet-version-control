import { app } from 'electron'
import * as electron from 'electron'

/**
 * DRM (Widevine) for Netflix, Spotify, Disney+ and other protected video.
 *
 * Facet uses castlabs' build of Electron ("Electron for Content Security"), which can
 * download and run Google's Widevine module. The module is fetched by the component
 * updater on first start and kept up to date afterwards. Pages opened before it is
 * ready need a reload.
 */

interface Components {
  whenReady(): Promise<unknown>
  status(): Record<string, { status: string; title?: string; version?: string | null }>
}

let ready = false

export function drmReady(): boolean {
  return ready
}

export function setupDrm(): void {
  const components = (electron as unknown as { components?: Components }).components
  if (!components) {
    console.warn('[drm] this Electron build has no Widevine support (install the castlabs build)')
    return
  }
  components
    .whenReady()
    .then(() => {
      ready = true
      const status = components.status()
      const widevine = Object.values(status).find((c) => /widevine/i.test(c.title ?? ''))
      console.log('[drm] Widevine ready', widevine?.version ?? '')
    })
    .catch((err) => console.error('[drm] Widevine could not be set up:', err))
}
