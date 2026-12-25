import { SITE_PATTERN } from './browser/sitePattern'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { cleanTemplate, isSearchEngineId, type SiteSearch } from '@shared/browser'
import { DEFAULT_SETTINGS, isAppId, type Settings, type WindowBounds } from '@shared/types'

/**
 * Settings shared by all Facet apps. Each app runs in its own process, so writes
 * re-read the file and apply only the changed keys, and every app watches the file
 * to pick up changes made by the others (theme, accent, ...).
 */

const file = (): string => join(app.getPath('appData'), 'Facet', 'settings.json')

let current: Settings = { ...DEFAULT_SETTINGS }
let pendingPatch: Record<string, unknown> = {}
let writeTimer: NodeJS.Timeout | null = null
let lastWritten = ''

const HEX = /^#[0-9a-f]{6}$/i
const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : undefined

function validBounds(b: unknown): b is WindowBounds {
  const v = b as Record<string, unknown> | undefined
  return !!v && ['x', 'y', 'width', 'height'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k])) && typeof v.maximized === 'boolean'
}

/** Keeps only known keys with valid values, so a bad file or a bad IPC call can't corrupt settings. */
function sanitize(input: unknown, base: Settings): Settings {
  const out: Settings = { ...base, windowBounds: { ...base.windowBounds } }
  if (!input || typeof input !== 'object') return out
  const v = input as Record<string, unknown>
  if (v.theme === 'dark' || v.theme === 'light' || v.theme === 'system') out.theme = v.theme
  if (typeof v.accent === 'string' && HEX.test(v.accent)) out.accent = v.accent
  if (isSearchEngineId(v.searchEngine)) out.searchEngine = v.searchEngine
  for (const key of ['searchSuggestions', 'reduceMotion', 'adblock', 'stripTracking', 'swipeNav', 'forceDark', 'gpc', 'secureDns', 'browserRestore', 'browserRailCollapsed', 'privateTor', 'playerResume', 'playerAutoSubtitles', 'editorWordWrap', 'editorMinimap', 'editorAutoSave', 'recentItems', 'hubShortcut', 'hubAtLogin'] as const) {
    if (typeof v[key] === 'boolean') out[key] = v[key] as boolean
  }
  if (Array.isArray(v.adblockAllow)) {
    out.adblockAllow = [...new Set(v.adblockAllow.filter((h): h is string => typeof h === 'string' && /^[\w.-]{1,253}$/.test(h)))].slice(0, 5000)
  }
  if (Array.isArray(v.darkExcept)) {
    out.darkExcept = [...new Set(v.darkExcept.filter((h): h is string => typeof h === 'string' && /^[\w.-]{1,253}$/.test(h)))].slice(0, 5000)
  }
  if (Array.isArray(v.siteSearches)) {
    const seen = new Set<string>()
    out.siteSearches = (v.siteSearches as SiteSearch[])
      .filter((x) => x && typeof x.host === 'string' && /^[\w.-]{1,253}$/.test(x.host) && typeof x.name === 'string' && typeof x.url === 'string' && cleanTemplate(x.url) && !seen.has(x.host) && !!seen.add(x.host))
      .map((x) => ({ host: x.host, name: x.name.slice(0, 60), url: x.url, ...(x.learned === true && { learned: true }) }))
      .slice(0, 300)
  }
  if (Array.isArray(v.ieSites)) {
    out.ieSites = [...new Set(v.ieSites.filter((h): h is string => typeof h === 'string' && /^[\w.-]{1,253}$/.test(h)).map((h) => h.toLowerCase()))].slice(0, 500)
  }
  const sleep = num(v.sleepTabsMin, 0, 1440)
  if (sleep !== undefined) out.sleepTabsMin = Math.round(sleep)
  if (v.proxyMode === 'system' || v.proxyMode === 'direct' || v.proxyMode === 'manual') out.proxyMode = v.proxyMode
  if (v.proxyScheme === 'http' || v.proxyScheme === 'https' || v.proxyScheme === 'socks5') out.proxyScheme = v.proxyScheme
  if (typeof v.proxyHost === 'string' && /^[a-z0-9.-]{0,253}$|^\[[0-9a-f:]{2,45}\]$/i.test(v.proxyHost.trim())) out.proxyHost = v.proxyHost.trim()
  const proxyPort = num(v.proxyPort, 1, 65535)
  if (proxyPort !== undefined) out.proxyPort = Math.round(proxyPort)
  if (v.proxyDefault === 'proxy' || v.proxyDefault === 'direct') out.proxyDefault = v.proxyDefault
  if (Array.isArray(v.proxySites)) {
    out.proxySites = [...new Set(v.proxySites.filter((p): p is string => typeof p === 'string').map((p) => p.trim().toLowerCase()).filter((p) => SITE_PATTERN.test(p)))].slice(0, 500)
  }
  const volume = num(v.playerVolume, 0, 1)
  if (volume !== undefined) out.playerVolume = volume
  const fontSize = num(v.editorFontSize, 8, 40)
  if (fontSize !== undefined) out.editorFontSize = Math.round(fontSize)
  const tabSize = num(v.editorTabSize, 1, 8)
  if (tabSize !== undefined) out.editorTabSize = Math.round(tabSize)
  if (typeof v.editorShell === 'string' && v.editorShell.length < 1024) out.editorShell = v.editorShell
  if (v.windowBounds && typeof v.windowBounds === 'object') {
    for (const [id, b] of Object.entries(v.windowBounds as Record<string, unknown>)) {
      if (isAppId(id) && validBounds(b)) out.windowBounds[id] = b
    }
  }
  return out
}

function readDisk(): Settings {
  try {
    if (existsSync(file())) {
      const raw = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Settings> | null
      const s = sanitize(raw, DEFAULT_SETTINGS)
      // Older versions saved an example address as if it were a proxy you had set up.
      if (raw && raw.proxyExampleCleared !== true && s.proxyMode !== 'manual' && s.proxyScheme === 'socks5' && s.proxyHost === '127.0.0.1' && s.proxyPort === 1080) s.proxyHost = ''
      return s
    }
  } catch (err) {
    console.warn('[settings] could not read settings, using defaults:', err)
  }
  return { ...DEFAULT_SETTINGS }
}

const listeners = new Set<(next: Settings, prev: Settings) => void>()

/** Lets main-process features react to setting changes (adblock, DNS, theme, ...). */
export function onSettingsChange(fn: (next: Settings, prev: Settings) => void): void {
  listeners.add(fn)
}

function setCurrent(next: Settings): void {
  const prev = current
  current = next
  for (const fn of listeners) fn(current, prev)
}

export function loadSettings(): Settings {
  current = readDisk()
  // Pick up changes another Facet app writes.
  try {
    mkdirSync(dirname(file()), { recursive: true })
    let debounce: NodeJS.Timeout | null = null
    watch(dirname(file()), (_event, name) => {
      if (name !== 'settings.json') return
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => {
        let text = ''
        try {
          text = readFileSync(file(), 'utf8')
        } catch {
          return
        }
        if (text === lastWritten) return // our own write
        setCurrent(sanitize({ ...readDisk(), ...pendingPatch }, DEFAULT_SETTINGS))
      }, 150)
    })
  } catch (err) {
    console.warn('[settings] cannot watch settings file:', err)
  }
  return current
}

export function getSettings(): Settings {
  return current
}

export function updateSettings(patch: unknown): Settings {
  const next = sanitize(patch, current)
  // Remember which keys changed so the write merges just those into the file.
  for (const key of Object.keys(next) as (keyof Settings)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) pendingPatch[key] = next[key]
  }
  setCurrent(next)
  if (writeTimer) clearTimeout(writeTimer)
  writeTimer = setTimeout(writeNow, 300)
  return current
}

function writeNow(): void {
  if (writeTimer) clearTimeout(writeTimer)
  writeTimer = null
  if (Object.keys(pendingPatch).length === 0) return
  try {
    const disk = readDisk()
    const patch = pendingPatch as Partial<Settings>
    const merged = sanitize({ ...disk, ...patch, windowBounds: { ...disk.windowBounds, ...(patch.windowBounds ?? {}) } }, DEFAULT_SETTINGS)
    pendingPatch = {}
    mkdirSync(dirname(file()), { recursive: true })
    lastWritten = JSON.stringify(merged, null, 2)
    writeFileSync(file() + '.tmp', lastWritten)
    renameSync(file() + '.tmp', file()) // atomic replace: a crash mid-write never leaves a half file
  } catch (err) {
    console.error('[settings] could not save settings:', err)
  }
}

/** Writes pending changes immediately (call before quitting). */
export function flushSettings(): void {
  if (writeTimer) writeNow()
}
