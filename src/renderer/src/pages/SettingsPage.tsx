import type React from 'react'
import { useState } from 'react'
import { SEARCH_ENGINES, type SearchEngineId } from '@shared/browser'
import { X } from 'lucide-react'
import { APP_IDS, APPS, type Settings } from '@shared/types'
import { AppIcon } from '../components/AppIcon'
import { Select } from '../components/Select'
import { UpdateSettings } from '../components/UpdatePrompt'
import { useStore } from '../store'

const ACCENTS = ['#7C6BFF', '#22D3EE', '#0EA5E9', '#A855F7', '#10B981', '#F59E0B', '#F43F5E']

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-text">
        <div className="setting-label">{label}</div>
        {hint && <div className="setting-hint">{hint}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

function Toggle({ value, onChange, label }: { value: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button role="switch" aria-checked={value} aria-label={label} className={`toggle${value ? ' on' : ''}`} onClick={() => onChange(!value)}>
      <span />
    </button>
  )
}

/** Settings open as a panel over the app (Ctrl+,). Appearance is shared by every Facet app. */
export function SettingsOverlay() {
  const open = useStore((s) => s.settingsOpen)
  const close = useStore((s) => s.setSettingsOpen)
  if (!open) return null
  return (
    <div className="settings-overlay" role="dialog" aria-label="Settings">
      <button className="icon-btn settings-close" onClick={() => close(false)} aria-label="Close settings" title="Close (Esc)">
        <X size={18} />
      </button>
      <SettingsPage />
    </div>
  )
}

function SettingsPage() {
  const settings = useStore((s) => s.settings)
  const launch = useStore((s) => s.launch)
  const update = useStore((s) => s.updateSettings)
  const set = <K extends keyof Settings>(key: K) => (value: Settings[K]) => update({ [key]: value } as Partial<Settings>)

  return (
    <div className="settings">
      <h1>Settings</h1>

      <section>
        <h2>Appearance</h2>
        <p className="setting-hint section-note">Shared by all Facet apps.</p>
        <Row label="Theme">
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {(['dark', 'light', 'system'] as const).map((t) => (
              <button key={t} role="radio" aria-checked={settings.theme === t} className={settings.theme === t ? 'on' : ''} onClick={() => set('theme')(t)}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Accent color">
          <div className="swatches">
            {ACCENTS.map((c) => (
              <button
                key={c}
                className={`swatch${settings.accent.toLowerCase() === c.toLowerCase() ? ' on' : ''}`}
                style={{ background: c }}
                aria-label={`Accent ${c}`}
                onClick={() => set('accent')(c)}
              />
            ))}
            <label className="swatch swatch-custom" title="Custom color">
              <input type="color" value={settings.accent} onChange={(e) => set('accent')(e.target.value)} aria-label="Custom accent color" />
            </label>
          </div>
        </Row>
        <Row label="Reduce motion" hint="Turn off animations.">
          <Toggle label="Reduce motion" value={settings.reduceMotion} onChange={set('reduceMotion')} />
        </Row>
      </section>

      {launch.app === 'browser' && <BrowserSettings />}
      {launch.app === 'player' && <PlayerSettings />}
      {launch.app === 'files' && <FilesSettings />}
      {launch.app === 'editor' && <EditorSettings />}

      <section>
        <h2>Facet apps</h2>
        <div className="app-list">
          {APP_IDS.map((id) => (
            <button key={id} className="app-list-item" disabled={id === launch.app} onClick={() => window.facet.openApp(id)}>
              <AppIcon app={id} size={34} tile />
              <span>
                <span className="setting-label">{APPS[id].name}</span>
                <span className="setting-hint">{APPS[id].kind}{id === launch.app ? ' · this app' : ''}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="about">
        <AppIcon app={launch.app} size={40} tile />
        <div>
          <div className="setting-label">
            {APPS[launch.app].name} {launch.version}
          </div>
          <div className="setting-hint">Part of Facet: nine apps for browsing, video, files, code, images, PDFs, archives, music and email.</div>
        </div>
      </section>
      <section>
        <UpdateSettings />
      </section>
    </div>
  )
}

function PlayerSettings() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  return (
    <section>
      <h2>Player</h2>
      <Row label="Continue where I left off" hint="Remembers your place in long videos and audio.">
        <Toggle label="Continue where I left off" value={settings.playerResume} onChange={(v) => update({ playerResume: v })} />
      </Row>
      <Row label="Show subtitles automatically" hint="Turns on the default subtitle track when a video has one.">
        <Toggle label="Show subtitles automatically" value={settings.playerAutoSubtitles} onChange={(v) => update({ playerAutoSubtitles: v })} />
      </Row>
    </section>
  )
}

function EditorSettings() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  return (
    <section>
      <h2>Editor</h2>
      <Row label="Font size" hint="Ctrl + and Ctrl − change it too; Ctrl 0 resets.">
        <input className="number-input" type="number" min={8} max={40} value={settings.editorFontSize} onChange={(e) => update({ editorFontSize: Number(e.target.value) || 14 })} aria-label="Font size" />
      </Row>
      <Row label="Tab size" hint="For new files. Open files keep the indentation they already use.">
        <div className="segmented" role="radiogroup" aria-label="Tab size">
          {[2, 4, 8].map((n) => (
            <button key={n} role="radio" aria-checked={settings.editorTabSize === n} className={settings.editorTabSize === n ? 'on' : ''} onClick={() => update({ editorTabSize: n })}>
              {n}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Word wrap" hint="Wrap long lines to the window (Alt+Z).">
        <Toggle label="Word wrap" value={settings.editorWordWrap} onChange={(v) => update({ editorWordWrap: v })} />
      </Row>
      <Row label="Minimap" hint="A small overview of the file beside the scroll bar.">
        <Toggle label="Minimap" value={settings.editorMinimap} onChange={(v) => update({ editorMinimap: v })} />
      </Row>
      <Row label="Save automatically" hint="Saves a second after you stop typing.">
        <Toggle label="Save automatically" value={settings.editorAutoSave} onChange={(v) => update({ editorAutoSave: v })} />
      </Row>
      <Row label="Terminal shell" hint="Leave empty for PowerShell 7 if installed, otherwise Windows PowerShell. Examples: cmd.exe, C:\\Program Files\\Git\\bin\\bash.exe">
        <input className="text-input" defaultValue={settings.editorShell} placeholder="PowerShell" spellCheck={false} onBlur={(e) => update({ editorShell: e.target.value.trim() })} aria-label="Terminal shell" />
      </Row>
    </section>
  )
}

function FilesSettings() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  return (
    <section>
      <h2>Files</h2>
      <Row label="Show hidden files" hint="Files whose names start with a dot, and system files.">
        <Toggle label="Show hidden files" value={settings.filesShowHidden} onChange={(v) => update({ filesShowHidden: v })} />
      </Row>
      <Row label="View">
        <div className="segmented" role="radiogroup" aria-label="View">
          {(['list', 'grid'] as const).map((v) => (
            <button key={v} role="radio" aria-checked={settings.filesView === v} className={settings.filesView === v ? 'on' : ''} onClick={() => update({ filesView: v })}>
              {v === 'list' ? 'Details' : 'Icons'}
            </button>
          ))}
        </div>
      </Row>
    </section>
  )
}

const SLEEP_OPTIONS = [
  [0, 'Never'],
  [5, 'After 5 minutes'],
  [15, 'After 15 minutes'],
  [30, 'After 30 minutes'],
  [60, 'After 1 hour']
] as const

function BrowserSettings() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [clearing, setClearing] = useState<'idle' | 'confirm' | 'done'>('idle')
  const set = <K extends keyof Settings>(key: K) => (value: Settings[K]) => update({ [key]: value } as Partial<Settings>)

  const clearData = async (): Promise<void> => {
    await window.facet.browser.clearData()
    setClearing('done')
  }

  return (
    <>
      <section>
        <h2>Browser</h2>
        <Row label="Search engine">
          <Select
            aria-label="Search engine"
            value={settings.searchEngine}
            onChange={set('searchEngine')}
            options={(Object.keys(SEARCH_ENGINES) as SearchEngineId[]).map((id) => ({ value: id, label: SEARCH_ENGINES[id].name }))}
          />
        </Row>
        <Row label="Continue where you left off" hint="Opens your tabs and spaces from last time when Auralis starts. Private tabs are never kept.">
          <Toggle label="Continue where you left off" value={settings.browserRestore} onChange={set('browserRestore')} />
        </Row>
        <Row label="Put background tabs to sleep" hint="Unloads tabs you haven't looked at in a while to free memory. Tabs playing sound and private tabs stay awake.">
          <Select
            aria-label="Put background tabs to sleep"
            value={settings.sleepTabsMin}
            onChange={set('sleepTabsMin')}
            options={SLEEP_OPTIONS.map(([v, label]) => ({ value: v, label }))}
          />
        </Row>
      </section>

      <section>
        <h2>Privacy</h2>
        <Row label="Block ads and trackers" hint="Uses EasyList, EasyPrivacy, uBlock Origin and other public filter lists, refreshed every few days.">
          <Toggle label="Block ads and trackers" value={settings.adblock} onChange={set('adblock')} />
        </Row>
        <Row label="Remove tracking from links" hint="Strips parameters like utm_source and fbclid from addresses you open.">
          <Toggle label="Remove tracking from links" value={settings.stripTracking} onChange={set('stripTracking')} />
        </Row>
        <Row label="Ask sites not to sell or share my data" hint="Sends the Global Privacy Control and Do Not Track signals.">
          <Toggle label="Global Privacy Control" value={settings.gpc} onChange={set('gpc')} />
        </Row>
        <Row label="Secure DNS" hint="Looks up addresses over an encrypted connection (Cloudflare, Quad9) when your network allows it.">
          <Toggle label="Secure DNS" value={settings.secureDns} onChange={set('secureDns')} />
        </Row>
        {settings.adblockAllow.length > 0 && (
          <Row label="Sites where ads are allowed">
            <div className="chip-list">
              {settings.adblockAllow.map((host) => (
                <span key={host} className="chip">
                  {host}
                  <button aria-label={`Block ads on ${host} again`} onClick={() => update({ adblockAllow: settings.adblockAllow.filter((h) => h !== host) })}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          </Row>
        )}
        <Row label="Clear browsing data" hint="Deletes history, cookies, site data and the cache. Bookmarks and downloaded files are kept.">
          {clearing === 'idle' && (
            <button className="btn" onClick={() => setClearing('confirm')}>
              Clear…
            </button>
          )}
          {clearing === 'confirm' && (
            <span className="btn-row">
              <button className="btn" onClick={() => setClearing('idle')}>
                Cancel
              </button>
              <button className="btn danger" onClick={clearData}>
                Delete all
              </button>
            </span>
          )}
          {clearing === 'done' && <span className="setting-hint">Cleared</span>}
        </Row>
      </section>
    </>
  )
}
