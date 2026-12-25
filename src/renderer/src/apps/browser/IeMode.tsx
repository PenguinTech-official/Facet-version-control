import { useEffect, useRef, useState } from 'react'
import { MonitorCog, TriangleAlert } from 'lucide-react'
import { ieHost, isLocalHost, type IeEvent, type Route } from '@shared/browser'
import { useStore } from '../../store'
import { PopoverButton } from './Popovers'

/** Whether a tab at this address is shown in Internet Explorer mode. */
export const usesIe = (url: string, route: Route, sites: string[]): boolean => (route === 'normal' || route === 'direct') && sites.includes(ieHost(url))

/** In the toolbar on devices of your own network, and on every site already in IE mode. */
export function IeButton({ url, route }: { url: string; route: Route }) {
  const [open, setOpen] = useState(false)
  const sites = useStore((s) => s.settings.ieSites)
  const update = useStore((s) => s.updateSettings)
  const host = ieHost(url)
  const on = sites.includes(host)
  if (!host || (route !== 'normal' && route !== 'direct') || (!on && !isLocalHost(host))) return null
  return (
    <PopoverButton
      open={open}
      setOpen={setOpen}
      label={on ? 'This site opens in Internet Explorer mode' : 'Internet Explorer mode'}
      className={`ie-mode${on ? ' on' : ''}`}
      icon={<MonitorCog size={16} />}
      badge={on ? <span className="connection-label">IE mode</span> : null}
    >
      <div className="popover-head">
        <div className="popover-title">Internet Explorer mode</div>
        <div className="setting-hint">
          {on ? `${host} always opens in this mode.` : 'For cameras and recorders whose live view needs an old plug-in. Those plug-ins can control this PC, so allow only devices you trust.'}
        </div>
      </div>
      <button
        className="popover-row"
        onClick={() => {
          setOpen(false)
          update({ ieSites: on ? sites.filter((h) => h !== host) : [...sites, host] })
        }}
      >
        <MonitorCog size={15} />
        <span>{on ? 'Go back to the normal view' : `Allow for ${host}`}</span>
      </button>
    </PopoverButton>
  )
}

/** The page area of a tab in IE mode. IE draws in its own window on top of this element, so it hides under menus. */
export function IeView({ tabId, url, route, active, onEvent }: { tabId: string; url: string; route: Route; active: boolean; onEvent(e: IeEvent): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [problem, setProblem] = useState('')
  const [covered, setCovered] = useState(false)
  const [run, setRun] = useState(0)
  const first = useRef(url)
  first.current = url
  const events = useRef(onEvent)
  events.current = onEvent
  const isActive = useRef(active)
  isActive.current = active

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let last = ''
    const measure = () => {
      const r = el.getBoundingClientRect()
      const k = window.devicePixelRatio
      let show = isActive.current && r.width > 20 && r.height > 20
      // Something of Auralis over the page (a menu, a question, Settings)? A web page can't be drawn above IE.
      for (let i = 0; show && i <= 8; i++)
        for (let j = 0; show && j <= 8; j++) {
          const top = document.elementFromPoint(r.left + 2 + ((r.width - 4) * i) / 8, r.top + 2 + ((r.height - 4) * j) / 8)
          // (What's around the page shows at its rounded corners: that isn't on top of it.)
          if (top && !el.contains(top) && !top.contains(el)) show = false
        }
      return { x: r.left * k, y: r.top * k, w: r.width * k, h: r.height * k, show }
    }
    setProblem('')
    const off = window.facet.browser.onIeEvent((tab, e) => {
      if (tab !== tabId) return
      if (e.type === 'ended') setProblem('The page stopped working. A plug-in may have crashed.')
      events.current(e)
    })
    void window.facet.browser.ieOpen(tabId, first.current, route, measure()).then((why) => why && setProblem(why))
    const timer = setInterval(() => {
      const p = measure()
      const now = JSON.stringify(p)
      if (now === last) return
      last = now
      setCovered(isActive.current && !p.show)
      window.facet.browser.ieCommand(tabId, { cmd: 'place', ...p })
    }, 80)
    return () => {
      clearInterval(timer)
      off()
      window.facet.browser.ieCommand(tabId, { cmd: 'close' })
    }
  }, [tabId, route, run])

  return (
    <div ref={ref} className="ie-view">
      {problem ? (
        <div className="page-error">
          <TriangleAlert size={34} />
          <h2>Internet Explorer mode isn't working</h2>
          <p className="setting-hint">{problem}</p>
          <button className="btn primary" onClick={() => setRun((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : (
        covered && <p className="setting-hint">The page shows again when the menu closes.</p>
      )}
    </div>
  )
}
