import type React from 'react'
import { useEffect, useState } from 'react'
import { SEARCH_ENGINES, cleanTemplate, ieHost, parseProxy, siteHost, type ImportSource, type SearchEngineId } from '@shared/browser'
import { X } from 'lucide-react'
import { APPS, SUITE_APPS, type Settings } from '@shared/types'
import type { HubStatus } from '@shared/recent'
import { AppIcon } from '../components/AppIcon'
import { Select } from '../components/Select'
import { UpdateSettings } from '../components/UpdatePrompt'
import { useStore } from '../store'
import { proxyText } from '../apps/browser/ProxyProblem'
import { useExtensions } from '../apps/browser/useExtensions'
import { torLabel, useTorStatus } from '../apps/browser/useTor'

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

function Toggle({ value, onChange, label, disabled }: { value: boolean; onChange(v: boolean): void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={value} aria-label={label} disabled={disabled} className={`toggle${value ? ' on' : ''}`} onClick={() => onChange(!value)}>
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

export function SettingsPage() {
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
      {launch.app === 'editor' && <EditorSettings />}
      {launch.app === 'hub' && <HubSettings />}

      <section>
        <h2>Facet apps</h2>
        <div className="app-list">
          {SUITE_APPS.map((id) => (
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
          <div className="setting-hint">
            {launch.app === 'hub' ? 'Eight apps' : 'Part of Facet: eight apps'} for browsing, video, files, code, images, PDFs, archives, music and email.
          </div>
        </div>
      </section>
      <section>
        <UpdateSettings />
      </section>
    </div>
  )
}

function HubSettings() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [status, setStatus] = useState<HubStatus | null>(null)
  const [cleared, setCleared] = useState(false)
  useEffect(() => {
    window.facet.hub.status().then(setStatus)
  }, [settings.hubShortcut])
  const label = status?.shortcutLabel ?? 'Win+Alt+F'
  return (
    <section>
      <h2>Facet launcher</h2>
      <Row label={`Open with ${label}`} hint={status?.shortcutError ?? 'Or click Facet in the tray, by the clock.'}>
        <Toggle label={`Open with ${label}`} value={settings.hubShortcut} onChange={(v) => update({ hubShortcut: v })} />
      </Row>
      <Row
        label="Start with Windows"
        hint={status && !status.installed ? 'Works in the installed app.' : 'Facet waits in the tray, ready for the shortcut.'}
      >
        <Toggle label="Start with Windows" value={settings.hubAtLogin} onChange={(v) => update({ hubAtLogin: v })} />
      </Row>
      <Row label="Recent items" hint="The apps note the folders, files and projects you open, for this list. Auralis and Elaris never add anything.">
        <Toggle label="Recent items" value={settings.recentItems} onChange={(v) => update({ recentItems: v })} />
      </Row>
      <Row label="Clear the recent list" hint={cleared ? 'Cleared.' : 'Removes everything in it now.'}>
        <button className="btn" onClick={() => window.facet.recent.clear().then(() => setCleared(true))}>
          Clear
        </button>
      </Row>
      <Row label="Quit Facet" hint="Closes the launcher; your apps stay open. Open Facet from Start to bring it back.">
        <button className="btn" onClick={() => window.facet.hub.quit()}>
          Quit
        </button>
      </Row>
    </section>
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
        <Row label="Search suggestions" hint="Sends the words you type in the address bar to your search engine as you type. Never addresses, and never in private or Tor tabs.">
          <Toggle label="Search suggestions" value={settings.searchSuggestions} onChange={set('searchSuggestions')} />
        </Row>
        <Row label="Continue where you left off" hint="When Auralis starts, opens the tab you were on last. Private tabs are never kept.">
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

      <Extensions />

      <SiteSearches />

      <ImportSettings />

      <IeSites />

      <ProxySettings />

      <section>
        <h2>Touchpad</h2>
        <Row label="Swipe back and forward" hint="Two fingers sideways on the touchpad, where the page itself doesn't scroll that way. Two fingers apart zoom in.">
          <Toggle label="Swipe back and forward" value={settings.swipeNav} onChange={set('swipeNav')} />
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

/** Chrome extensions: Bitwarden with one click, others from the Chrome Web Store or a file. */
function Extensions() {
  const list = useExtensions()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState('')
  const add = async (what: 'bitwarden' | 'file' | 'folder' | `store:${string}`): Promise<void> => {
    setBusy(what)
    setError('')
    setError(await window.facet.browser.extensionAdd(what))
    setBusy('')
  }
  return (
    <section id="settings-extensions">
      <h2>Extensions</h2>
      {list.map((x) => (
        <Row key={x.key} label={x.name} hint={`Version ${x.version}${x.enabled && !x.running ? '. It could not start.' : x.asks ? '. A newer version wants more access.' : x.key === 'bitwarden' || x.store ? '. Updates itself when Auralis starts.' : ''}${x.proxy ? ' Your normal tabs connect through it now.' : ''}`}>
          {removing === x.key ? (
            <span className="btn-row">
              <button className="btn" onClick={() => setRemoving('')}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => (setRemoving(''), void window.facet.browser.extensionRemove(x.key))}>
                Remove with its data
              </button>
            </span>
          ) : (
            <span className="btn-row">
              {x.asks && x.store && (
                <button className="btn primary" disabled={busy !== ''} onClick={() => void add(`store:${x.store}`)}>
                  Update…
                </button>
              )}
              <button className="btn" onClick={() => setRemoving(x.key)}>
                Remove…
              </button>
              <Toggle label={x.name} value={x.enabled} onChange={(on) => void window.facet.browser.extensionEnable(x.key, on)} />
            </span>
          )}
        </Row>
      ))}
      {!list.some((x) => x.key === 'bitwarden') && (
        <Row label="Bitwarden" hint="The password manager's own extension, about 35 MB from Bitwarden's page on GitHub. It keeps your passwords; Auralis never sees them.">
          <button className="btn primary" disabled={busy !== ''} onClick={() => void add('bitwarden')}>
            {busy === 'bitwarden' ? 'Downloading…' : 'Add'}
          </button>
        </Row>
      )}
      <Row label="Chrome Web Store" hint="Open an extension's page there: Auralis then offers to add it.">
        <button
          className="btn"
          onClick={() => {
            useStore.getState().openTab({ url: 'https://chromewebstore.google.com/category/extensions' })
            useStore.getState().setSettingsOpen(false)
          }}
        >
          Open the store
        </button>
      </Row>
      <Row label="From your PC" hint="A .zip or .crx file, or an unpacked folder. Many extensions work, not all. VPN extensions only change how normal tabs connect. Firefox add-ons don't work. Not used in private, proxy or Tor windows.">
        <span className="btn-row">
          <button className="btn" disabled={busy !== ''} onClick={() => void add('file')}>
            File…
          </button>
          <button className="btn" disabled={busy !== ''} onClick={() => void add('folder')}>
            Folder…
          </button>
        </span>
      </Row>
      {error && (
        <p className="setting-hint setting-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function ImportSettings() {
  const [sources, setSources] = useState<ImportSource[] | null>(null)
  const [from, setFrom] = useState('')
  const [state, setState] = useState<'idle' | 'busy' | string>('idle')
  useEffect(() => {
    void window.facet.browser.importSources().then((s) => {
      setSources(s)
      setFrom(s[0]?.id ?? '')
    })
  }, [])
  const start = async (): Promise<void> => {
    setState('busy')
    const r = await window.facet.browser.importRun(from)
    const done = r.bookmarks === undefined ? '' : `Added ${r.bookmarks} bookmark${r.bookmarks === 1 ? '' : 's'} and ${r.pages} page${r.pages === 1 ? '' : 's'} of history.`
    setState([done, r.error].filter(Boolean).join(' '))
  }
  const said = state !== 'idle' && state !== 'busy' ? state : ''
  return (
    <section id="settings-import">
      <h2>Import</h2>
      <Row label="Bookmarks and history" hint={said || (sources?.length === 0 ? "Chrome and Edge have nothing to import on this PC." : "Copies them from Chrome or Edge. Nothing changes there, and passwords aren't touched.")}>
        {!!sources?.length && (
          <span className="btn-row">
            <Select aria-label="Import from" value={from} onChange={setFrom} options={sources.map((s) => ({ value: s.id, label: s.name }))} />
            <button className="btn" disabled={state === 'busy'} onClick={() => void start()}>
              {state === 'busy' ? 'Importing…' : 'Import'}
            </button>
          </span>
        )}
      </Row>
    </section>
  )
}

const SITE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$|^\*$/i

/** Auralis' proxy: Windows' setting, none, or a manual HTTP / HTTPS / SOCKS5 proxy with per-site rules. */
/** Sites that open in Internet Explorer mode; public addresses can only be added here. */
/** Sites you can search in from the address bar, besides the well-known ones Auralis has. */
function SiteSearches() {
  const sites = useStore((s) => s.settings.siteSearches)
  const update = useStore((s) => s.updateSettings)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const add = (): void => {
    const t = text.trim()
    const url = cleanTemplate(/^https?:\/\//i.test(t) ? t : `https://${t}`)
    if (!url) return setError('Search for something on the site, copy the address of the results, and put %s where your words were.')
    const host = siteHost(url.replace('%s', 'x'))
    update({ siteSearches: [{ host, name: host, url }, ...sites.filter((s) => s.host !== host)] })
    setText('')
    setError('')
  }
  return (
    <section>
      <h2>Search in a site</h2>
      <Row
        label="Add a site"
        hint="In the address bar, type part of a site's name and press Tab, or type @ and its name. YouTube, Wikipedia, GitHub, Amazon and others are built in, and sites you visit that offer it are added by themselves."
      >
        <div className="proxy-server">
          <input
            className="text-input"
            value={text}
            placeholder="example.com/search?q=%s"
            aria-label="Search address of a site, with %s for the words"
            spellCheck={false}
            onChange={(e) => (setText(e.target.value), setError(''))}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <button className="btn" onClick={add}>
            Add
          </button>
        </div>
      </Row>
      {error && <p className="setting-hint warn" role="alert">{error}</p>}
      {sites.length > 0 && (
        <Row label="Your sites">
          <div className="chip-list">
            {sites.map((s) => (
              <span key={s.host} className="chip" title={s.url}>
                {s.name}
                <button aria-label={`Remove ${s.name}`} onClick={() => update({ siteSearches: sites.filter((x) => x.host !== s.host) })}>
                  ×
                </button>
              </span>
            ))}
          </div>
        </Row>
      )}
    </section>
  )
}

function IeSites() {
  const sites = useStore((s) => s.settings.ieSites)
  const update = useStore((s) => s.updateSettings)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const add = (): void => {
    const t = text.trim()
    const host = ieHost(/^https?:\/\//i.test(t) ? t : `http://${t}`)
    if (!host || !/[a-z0-9]/i.test(t)) return setError('Type an address such as 192.168.1.64 or camera.example.com.')
    update({ ieSites: [...new Set([...sites, host])] })
    setText('')
    setError('')
  }
  return (
    <section>
      <h2>Internet Explorer mode</h2>
      <Row
        label="Sites that open in this mode"
        hint="For cameras and recorders whose live view needs an old plug-in. Those plug-ins can control this PC, so add only devices you trust. Not used in private, proxy or Tor windows."
      >
        <div className="proxy-server">
          <input
            className="text-input"
            value={text}
            placeholder="192.168.1.64"
            aria-label="Address to open in Internet Explorer mode"
            spellCheck={false}
            onChange={(e) => (setText(e.target.value), setError(''))}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <button className="btn" onClick={add}>
            Add
          </button>
        </div>
      </Row>
      {error && <p className="setting-hint warn" role="alert">{error}</p>}
      {sites.length > 0 && (
        <Row label="Allowed">
        <div className="chip-list">
          {sites.map((host) => (
            <span key={host} className="chip">
              {host}
              <button aria-label={`Stop opening ${host} in Internet Explorer mode`} onClick={() => update({ ieSites: sites.filter((h) => h !== host) })}>
                ×
              </button>
            </span>
          ))}
        </div>
        </Row>
      )}
    </section>
  )
}

function ProxySettings() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [sites, setSites] = useState(settings.proxySites.join('\n'))
  const [bad, setBad] = useState<string[]>([])
  const [probe, setProbe] = useState('https://example.com')
  const [route, setRoute] = useState('')
  const manual = settings.proxyMode === 'manual'
  const [serverError, setServerError] = useState('')
  const [login, setLogin] = useState<string | null>(null)
  const server = `${settings.proxyScheme}://${settings.proxyHost}:${settings.proxyPort}`
  useEffect(() => {
    void window.facet.browser.proxyLogin().then(setLogin)
  }, [server])

  /** The address as typed or pasted: a full one also fills in the type, the port and the sign-in. */
  const saveServer = async (text: string): Promise<void> => {
    setServerError('')
    if (!text.trim()) return update({ proxyHost: '' })
    const p = parseProxy(text)
    if (!p) return setServerError("That isn't a proxy address. Use a name or IP address, such as 192.168.1.10 or proxy.example.com. SOCKS4 isn't supported.")
    const next = await window.facet.setSettings({ proxyHost: p.host, ...(p.scheme && { proxyScheme: p.scheme }), ...(p.port && { proxyPort: p.port }) })
    useStore.setState({ settings: next })
    if (p.user && (await window.facet.browser.setProxyLogin({ user: p.user, pass: p.pass ?? '' }))) setLogin(p.user)
  }

  const saveSites = (text: string): void => {
    const lines = text.split(/[\n,]+/).map((l) => l.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean)
    setBad(lines.filter((l) => !SITE.test(l)))
    update({ proxySites: lines.filter((l) => SITE.test(l)) })
  }

  const check = async (): Promise<void> => {
    const url = /^https?:\/\//i.test(probe) ? probe : `https://${probe}`
    if (!URL.canParse(url)) return setRoute("That isn't a web address.")
    setRoute('Checking…')
    setRoute(proxyText(await window.facet.browser.proxyTest(url, 'normal')))
  }

  return (
    <section>
      <h2>Connection</h2>
      <Row label="Private tabs use Tor" hint="Private tabs connect through the Tor network: sites can't see your address and your network can't see which sites you visit. Pages load slower; normal tabs aren't affected. This hides your address, but Auralis isn't Tor Browser: for the strongest anonymity use Tor Browser.">
        <Toggle label="Private tabs use Tor" value={settings.privateTor} onChange={(v) => update({ privateTor: v })} />
      </Row>
      {settings.privateTor && <TorRow />}
      <Row label="Proxy" hint="Windows' setting is what other browsers use. A SOCKS proxy (such as an SSH tunnel) also sends the site names through it.">
        <Select
          aria-label="Proxy"
          value={settings.proxyMode}
          onChange={(v) => update({ proxyMode: v })}
          options={[
            { value: 'system', label: "Windows' setting" },
            { value: 'direct', label: 'No proxy' },
            { value: 'manual', label: 'Manual' }
          ]}
        />
      </Row>
      {manual && (
        <>
          <Row label="Proxy server" hint="You can paste a full address, such as socks5://host:1080.">
            <div className="proxy-server">
              <Select
                aria-label="Proxy type"
                value={settings.proxyScheme}
                onChange={(v) => update({ proxyScheme: v })}
                options={[
                  { value: 'socks5', label: 'SOCKS5' },
                  { value: 'http', label: 'HTTP' },
                  { value: 'https', label: 'HTTPS' }
                ]}
              />
              <input
                key={settings.proxyHost}
                className="text-input"
                defaultValue={settings.proxyHost}
                placeholder="proxy.example.com"
                spellCheck={false}
                aria-label="Proxy host"
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={(e) => e.target.value.trim() !== settings.proxyHost && void saveServer(e.target.value)}
              />
              <input key={settings.proxyPort} className="number-input" type="number" min={1} max={65535} defaultValue={settings.proxyPort} aria-label="Proxy port" onBlur={(e) => update({ proxyPort: Number(e.target.value) || settings.proxyPort })} />
            </div>
          </Row>
          {serverError && <p className="setting-hint error section-note">{serverError}</p>}
          <ProxyLoginRow key={`${server} ${login}`} login={login} setLogin={setLogin} />
          <Row label="Sites" hint="One per line: example.com (with its subdomains), *.example.com, or * for all. Local addresses always go direct.">
            <div className="proxy-sites">
              <Select
                aria-label="Which sites use the proxy"
                value={settings.proxyDefault}
                onChange={(v) => update({ proxyDefault: v })}
                options={[
                  { value: 'proxy', label: 'All sites use it, except' },
                  { value: 'direct', label: 'Only these sites use it' }
                ]}
              />
              <textarea
                className="proxy-sites-list"
                value={sites}
                rows={4}
                spellCheck={false}
                placeholder={settings.proxyDefault === 'proxy' ? 'bank.example\n*.intranet.example' : 'example.org\n*.example.net'}
                aria-label={settings.proxyDefault === 'proxy' ? 'Sites that skip the proxy' : 'Sites that use the proxy'}
                onChange={(e) => setSites(e.target.value)}
                onBlur={(e) => saveSites(e.target.value)}
              />
              {bad.length > 0 && <div className="setting-hint error">Left out (not a site name): {bad.join(', ')}</div>}
            </div>
          </Row>
          {!settings.proxyHost && <p className="setting-hint error section-note">Enter the proxy's address: until then Auralis uses Windows' setting.</p>}
        </>
      )}
      <Row label="Check a site" hint="Tries it now and says whether the proxy works.">
        <div className="proxy-server">
          <input className="text-input" value={probe} onChange={(e) => (setProbe(e.target.value), setRoute(''))} onKeyDown={(e) => e.key === 'Enter' && void check()} spellCheck={false} aria-label="Address to check" />
          <button className="btn" onClick={() => void check()}>
            Check
          </button>
        </div>
      </Row>
      {route && (
        <p className="setting-hint section-note" role="status">
          {probe.replace(/^https?:\/\//, '')} → {route}
        </p>
      )}
    </section>
  )
}

/** The proxy's user name and password. The password goes straight to Windows' encrypted storage and never comes back. */
function ProxyLoginRow({ login, setLogin }: { login: string | null; setLogin(v: string | null): void }) {
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [error, setError] = useState('')
  const save = async (): Promise<void> => {
    if (!user.trim()) return setError('Enter the user name first.')
    if (await window.facet.browser.setProxyLogin({ user: user.trim(), pass })) setLogin(user.trim())
    else setError("Windows couldn't store the password, so it wasn't saved.")
  }
  return (
    <>
      <Row label="Proxy sign-in" hint="Only if your proxy needs one. Saved encrypted, for this proxy only.">
        {login !== null ? (
          <div className="proxy-server">
            <span className="setting-hint">Signs in as {login}</span>
            <button className="btn" onClick={() => void window.facet.browser.setProxyLogin(null).then(() => setLogin(null))}>
              Remove
            </button>
          </div>
        ) : (
          <div className="proxy-server">
            <input className="text-input login" value={user} placeholder="User name" autoComplete="off" spellCheck={false} aria-label="Proxy user name" onChange={(e) => (setUser(e.target.value), setError(''))} />
            <input className="text-input login" type="password" value={pass} placeholder="Password" autoComplete="off" aria-label="Proxy password" onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
            <button className="btn" onClick={() => void save()}>
              Save
            </button>
          </div>
        )}
      </Row>
      {error && <p className="setting-hint error section-note">{error}</p>}
    </>
  )
}

/** Tor's live status, and a button for new circuits (new exit addresses). */
function TorRow() {
  const tor = useTorStatus()
  const [busy, setBusy] = useState(false)
  return (
    <Row label="Tor" hint={torLabel(tor)}>
      <div className="proxy-server">
        <span className={`tor-badge ${tor.state}`} role="status">
          <span className="tor-dot" />
          {tor.state === 'ready' ? 'Connected' : tor.state === 'starting' ? `${tor.progress}%` : tor.state === 'error' ? 'Not working' : 'Off'}
        </span>
        <button
          className="btn"
          disabled={busy}
          title="Restarts Tor: private tabs get new circuits and new addresses"
          onClick={async () => {
            setBusy(true)
            await window.facet.browser.torNewCircuits()
            setBusy(false)
          }}
        >
          {tor.state === 'error' ? 'Try again' : 'New circuits'}
        </button>
      </div>
    </Row>
  )
}
