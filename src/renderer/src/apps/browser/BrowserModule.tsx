import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, RotateCw, TriangleAlert, X } from 'lucide-react'
import { PARTITION, routeOf, storeExtension, type IeEvent } from '@shared/browser'
import { moduleKeys } from '../../hooks/useShortcuts'
import { useStore } from '../../store'

interface ModuleProps {
  tabId: string
  active: boolean
}
import { CertWarning, isCertError } from './CertWarning'
import { IeButton, IeView, usesIe } from './IeMode'
import { Omnibox } from './Omnibox'
import { PageProblem } from './PageProblem'
import { ProxyProblem, TorProblem, isProxyError } from './ProxyProblem'
import { usePageEvents, useBookmarks } from './pageEvents'
import { ConnectionButton, DownloadsButton, ShieldButton } from './Popovers'
import { StartPage } from './StartPage'
import { ExtensionButtons, StoreBar, ToolsButton } from './Tools'

const ZOOM_STEPS = [0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]

interface FindState {
  open: boolean
  text: string
  active: number
  total: number
}

/** One browser tab. Each Facet tab of kind "browser" is a single web page in its own process. */
export default function BrowserModule({ tabId, active }: ModuleProps) {
  const tab = useStore((s) => s.tabs.find((t) => t.id === tabId))
  const engine = useStore((s) => s.settings.searchEngine)
  const sleepMin = useStore((s) => s.settings.sleepTabsMin)
  const setTabMeta = useStore((s) => s.setTabMeta)
  const isPrivate = tab?.private === true
  const connection = useStore((s) => s.connection)
  /** The session this tab uses: private, or the window's connection (Settings' road, direct, proxy, Tor). */
  const route = routeOf(isPrivate, connection)
  const privateTor = useStore((s) => s.settings.privateTor)
  const usesTor = route === 'tor' || (route === 'private' && privateTor)

  const [src, setSrc] = useState(tab?.url ?? '') // address the <webview> is created with
  const [url, setUrl] = useState(tab?.url ?? '') // address currently shown
  const [view, setView] = useState<WebviewTag | null>(null)
  const [ready, setReady] = useState(false)
  const [wcId, setWcId] = useState<number | null>(null)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [loading, setLoading] = useState(false)
  const [asleep, setAsleep] = useState(tab?.asleep === true) // restored tabs start unloaded
  const [error, setError] = useState<{ code: number; text: string; url: string } | null>(null)
  /** The page's site is trusted only because its certificate was accepted on the warning page. */
  const [certAccepted, setCertAccepted] = useState(false)
  /** Bumped on every navigation (a reload keeps the address), so the certificate state is checked each time. */
  const [navCount, setNavCount] = useState(0)
  useEffect(() => {
    setCertAccepted(false)
    if (wcId === null || !url.startsWith('https://')) return
    let live = true
    void window.facet.browser.certAccepted(wcId, url).then((v) => {
      if (!live) return
      setCertAccepted(v !== 'none')
      // The site's certificate changed since you accepted it: stop, and warn again over the page.
      if (v === 'changed') {
        view?.stop()
        setError({ code: -202, text: 'net::ERR_CERT_AUTHORITY_INVALID', url })
      }
    })
    return () => {
      live = false
    }
  }, [wcId, url, navCount])
  const [crashed, setCrashed] = useState(false)
  /** The tab began on the home page: Back leads there again, and Forward from there to the page it left. */
  const [fromHome, setFromHome] = useState(!tab?.url && !tab?.current)
  const [leftPage, setLeftPage] = useState('')
  useEffect(
    () => window.facet.browser.onProxyRefused((v) => v.webContentsId === wcId && setError({ code: -127, text: 'ERR_PROXY_AUTH_REQUESTED', url: v.url })),
    [wcId]
  )
  // ---------- Internet Explorer mode ----------

  const ieSites = useStore((s) => s.settings.ieSites)
  const ie = usesIe(url, route, ieSites)
  const inIe = useRef(ie)
  useEffect(() => {
    if (inIe.current === ie) return
    inIe.current = ie
    // The other engine opens the page anew, from the address shown.
    setSrc(urlRef.current)
    setReady(false)
    setWcId(null)
    setError(null)
    setLoading(false)
    setTabMeta(tabId, { loading: false })
    setNav({ back: false, forward: false })
  }, [ie, tabId, setTabMeta])
  const ieGo = (cmd: 'back' | 'forward' | 'reload' | 'stop'): void => window.facet.browser.ieCommand(tabId, { cmd })
  /** A line above the page: a sign-in filled in by Netrix, or an address IE mode refused. */
  const [note, setNote] = useState<{ text: string; url?: string; original?: boolean } | null>(null)
  /** The page's text was replaced by its translation. */
  const [translated, setTranslated] = useState(false)
  const pageCount = useRef(0)
  const signInNote = (ok: boolean, name: string): void =>
    setNote({ text: ok ? `Netrix filled in the sign-in${name ? ` for ${name}` : ''}. Auralis hasn't saved it.` : "Netrix sent a sign-in, but this page has no password box to put it in." })
  // A sign-in box is answered before the page (and so its id) is known here: keep the last note until it is.
  const [handed, setHanded] = useState<{ webContentsId: number; ok: boolean; name: string } | null>(null)
  useEffect(() => window.facet.browser.onSignInNote(setHanded), [])
  useEffect(() => {
    if (handed && handed.webContentsId === wcId) signInNote(handed.ok, handed.name)
  }, [handed, wcId])
  useEffect(() => {
    if (!note || note.url) return
    const t = setTimeout(() => setNote(null), 8000)
    return () => clearTimeout(t)
  }, [note])

  const [hoverUrl, setHoverUrl] = useState('')
  const [zoom, setZoom] = useState(1)
  const [find, setFind] = useState<FindState>({ open: false, text: '', active: 0, total: 0 })
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  /** The pointer is on the bar: it's unfolded (see the styles). */
  const [onBar, setOnBar] = useState(false)

  const omniRef = useRef<HTMLInputElement>(null)
  const findRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef(url)
  urlRef.current = url
  const faviconRef = useRef<string | undefined>(undefined)

  const blocked = usePageEvents((s) => (wcId !== null ? (s.blocked[wcId] ?? 0) : 0))
  const allPermissions = usePageEvents((s) => s.permissions)
  const permissions = useMemo(() => allPermissions.filter((p) => p.webContentsId === wcId), [allPermissions, wcId])
  const answer = usePageEvents((s) => s.answer)
  const bookmarked = useBookmarks((s) => s.bookmarks.some((b) => b.url === url))

  // ---------- navigation ----------

  const navigate = useCallback(
    (target: string) => {
      if (!target) return
      setError(null)
      setCrashed(false)
      setNote(null)
      setLeftPage('')
      if (inIe.current && usesIe(target, route, ieSites)) return window.facet.browser.ieCommand(tabId, { cmd: 'go', url: target })
      if (view && ready && !usesIe(target, route, ieSites)) view.loadURL(target).catch(() => undefined) // failures arrive as did-fail-load
      else {
        setSrc(target)
        setUrl(target)
      }
    },
    [view, ready, route, ieSites, tabId]
  )

  const goHome = (): void => {
    setLeftPage(urlRef.current)
    setFromHome(true)
    setSrc('')
    setUrl('')
    setReady(false)
    setWcId(null)
    setError(null)
    setCrashed(false)
    setNote(null)
    setTranslated(false)
    setHoverUrl('')
    setLoading(false)
    setCertAccepted(false)
    setFind({ open: false, text: '', active: 0, total: 0 })
    setNav({ back: false, forward: false })
    faviconRef.current = undefined
    setTabMeta(tabId, { current: '', title: isPrivate ? 'Private tab' : 'New tab', favicon: undefined, loading: false, audible: false })
  }
  const canBack = nav.back || (fromHome && src !== '')
  const canForward = nav.forward || (src === '' && leftPage !== '')
  const goBack = (): void => {
    if (nav.back) return ie ? ieGo('back') : view?.goBack()
    if (canBack) goHome()
  }
  const goForward = (): void => {
    if (nav.forward) return ie ? ieGo('forward') : view?.goForward()
    if (canForward) navigate(leftPage)
  }

  const reload = useCallback(
    (hard = false) => {
      if (!view || !ready) return
      setError(null)
      if (crashed) {
        setCrashed(false)
        view.loadURL(urlRef.current)
      } else if (hard) view.reloadIgnoringCache()
      else view.reload()
    },
    [view, ready, crashed]
  )

  const setZoomLevel = useCallback(
    (z: number) => {
      setZoom(z)
      view?.setZoomFactor(z)
    },
    [view]
  )

  const zoomStep = (dir: 1 | -1): void => {
    const i = ZOOM_STEPS.findIndex((z) => z >= zoom - 0.001)
    const next = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, (i < 0 ? 6 : i) + (dir > 0 && ZOOM_STEPS[i] > zoom + 0.001 ? 0 : dir)))]
    setZoomLevel(next)
  }

  const toggleBookmark = useCallback(() => {
    if (!/^https?:/.test(urlRef.current) || !view) return
    window.facet.browser.toggleBookmark({ url: urlRef.current, title: view.getTitle(), favicon: faviconRef.current })
  }, [view])

  // ---------- page events ----------

  useEffect(() => {
    if (!view) return
    const updateNav = (): void => {
      try {
        setNav({ back: view.canGoBack(), forward: view.canGoForward() })
      } catch {
        /* not attached yet */
      }
    }
    const record = (extra: { title?: string; favicon?: string } = {}): void => {
      // Private tabs and Tor windows leave no history.
      if (isPrivate || route === 'tor') return
      const u = view.getURL()
      if (!/^https?:/.test(u)) return
      window.facet.browser.addVisit({ url: u, title: extra.title ?? view.getTitle(), favicon: extra.favicon ?? faviconRef.current })
    }

    const handlers: Record<string, (e: never) => void> = {
      'dom-ready': () => {
        setReady(true)
        setWcId(view.getWebContentsId())
        updateNav()
      },
      'did-start-loading': () => {
        setLoading(true)
        setTabMeta(tabId, { loading: true })
      },
      'did-stop-loading': () => {
        setLoading(false)
        setTabMeta(tabId, { loading: false })
        updateNav()
      },
      'did-navigate': (e: { url: string }) => {
        const prevHost = hostOf(urlRef.current)
        setNavCount((n) => n + 1)
        setTranslated(false)
        pageCount.current++
        setUrl(e.url)
        setTabMeta(tabId, { current: e.url })
        setError(null)
        updateNav()
        if (hostOf(e.url) !== prevHost) {
          faviconRef.current = undefined
          setTabMeta(tabId, { favicon: undefined })
        }
        record()
      },
      'did-navigate-in-page': (e: { url: string; isMainFrame: boolean }) => {
        if (!e.isMainFrame) return
        setUrl(e.url)
        setTabMeta(tabId, { current: e.url })
        updateNav()
        record()
      },
      'page-title-updated': (e: { title: string }) => {
        setTabMeta(tabId, { title: e.title || hostOf(view.getURL()) })
        record({ title: e.title })
      },
      'page-favicon-updated': (e: { favicons: string[] }) => {
        const first = e.favicons[0]
        if (!first) return
        window.facet.browser.favicon(first, route).then((icon) => {
          if (!icon) return
          faviconRef.current = icon
          setTabMeta(tabId, { favicon: icon })
          record({ favicon: icon })
        })
      },
      'did-fail-load': (e: { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean }) => {
        // -3 = aborted (the user navigated elsewhere or stopped): not an error.
        if (e.isMainFrame && e.errorCode !== -3) setError({ code: e.errorCode, text: e.errorDescription, url: e.validatedURL })
      },
      'render-process-gone': () => setCrashed(true),
      'media-started-playing': () => setTabMeta(tabId, { audible: true }),
      'media-paused': () => setTabMeta(tabId, { audible: false }),
      'update-target-url': (e: { url: string }) => setHoverUrl(e.url),
      'found-in-page': (e: { result: { activeMatchOrdinal: number; matches: number } }) =>
        setFind((f) => ({ ...f, active: e.result.activeMatchOrdinal, total: e.result.matches })),
      'enter-html-full-screen': () => document.documentElement.classList.add('page-fullscreen'),
      'leave-html-full-screen': () => document.documentElement.classList.remove('page-fullscreen')
    }
    for (const [name, fn] of Object.entries(handlers)) view.addEventListener(name, fn as EventListener)
    return () => {
      for (const [name, fn] of Object.entries(handlers)) view.removeEventListener(name, fn as EventListener)
    }
  }, [view, tabId, isPrivate, route, setTabMeta])

  // The window switched its connection: the page opens again in that road's session.
  const shownRoute = useRef(route)
  useEffect(() => {
    if (route === shownRoute.current) return
    shownRoute.current = route
    if (/^https?:/.test(urlRef.current)) setSrc(urlRef.current)
    setReady(false)
    setError(null)
  }, [route])

  // Mute from the rail or the tab's menu.
  const muted = tab?.muted === true
  useEffect(() => {
    if (view && ready) view.setAudioMuted(muted)
  }, [view, ready, muted])

  // Keep zoom when the page changes.
  useEffect(() => {
    if (view && ready && zoom !== 1) view.setZoomFactor(zoom)
  }, [view, ready, url, zoom])

  // Extensions work on the page this window shows; on the home page and in Internet Explorer mode there's none.
  useEffect(() => {
    if (active && !isPrivate) window.facet.browser.activePage(src && !asleep && !ie && ready ? wcId : null)
  }, [active, isPrivate, src, asleep, ie, ready, wcId])
  useEffect(() => window.facet.browser.onExtensionTab((v) => v.webContentsId === wcId && useStore.getState().closeTab(tabId)), [wcId, tabId])

  // ---------- sleeping tabs ----------

  const hiddenSince = useRef<number | null>(null)
  useEffect(() => {
    hiddenSince.current = active ? null : Date.now()
    if (active && asleep) {
      setAsleep(false)
      setReady(false)
      setTabMeta(tabId, { asleep: false })
    }
  }, [active, asleep, tabId, setTabMeta])

  useEffect(() => {
    if (active || isPrivate || !sleepMin || !src || asleep || ie) return // a camera's live view stays awake
    const timer = setInterval(() => {
      const since = hiddenSince.current
      if (!since || Date.now() - since < sleepMin * 60_000) return
      try {
        if (view?.isCurrentlyAudible()) return // never put a tab that's playing sound to sleep
      } catch {
        /* ignore */
      }
      setSrc(urlRef.current)
      setReady(false)
      setView(null)
      setAsleep(true)
      setTabMeta(tabId, { asleep: true, loading: false })
    }, 30_000)
    return () => clearInterval(timer)
  }, [active, isPrivate, sleepMin, src, asleep, ie, view, tabId, setTabMeta])

  // ---------- keyboard ----------

  const openFind = (): void => {
    setFind((f) => ({ ...f, open: true }))
    requestAnimationFrame(() => findRef.current?.select())
  }

  const keyHandler = useRef<(e: KeyboardEvent) => boolean>(() => false)
  keyHandler.current = (e) => {
    const ctrl = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if ((ctrl && k === 'l') || k === 'f6' || (e.altKey && k === 'd')) {
      omniRef.current?.focus()
      return true
    }
    if (ctrl && k === 'j') {
      setDownloadsOpen(true)
      return true
    }
    if (e.altKey && k === 'arrowleft') return goBack(), true
    if (e.altKey && k === 'arrowright') return goForward(), true
    if (ie) {
      if ((ctrl && k === 'r') || k === 'f5') return ieGo('reload'), true
      return false
    }
    if (!view || !ready) return false
    if (ctrl && k === 'f') return openFind(), true
    if ((ctrl && k === 'r') || k === 'f5') return reload(e.shiftKey), true
    if (ctrl && k === 'd') return toggleBookmark(), true
    if (ctrl && e.shiftKey && k === 's') return screenshot(), true
    if (ctrl && !e.shiftKey && k === 'p') {
      if (wcId !== null) void window.facet.browser.pageTool(wcId, 'print').then((why) => why && setNote({ text: why }))
      return true
    }
    if (ctrl && (k === '=' || k === '+')) return zoomStep(1), true
    if (ctrl && k === '-') return zoomStep(-1), true
    if (ctrl && k === '0') return setZoomLevel(1), true
    if (k === 'f12' || (ctrl && e.shiftKey && k === 'i')) {
      if (view.isDevToolsOpened()) view.closeDevTools()
      else view.openDevTools()
      return true
    }
    return false
  }

  useEffect(() => {
    if (!active) return
    const handler = (e: KeyboardEvent): boolean => keyHandler.current(e)
    moduleKeys.current = handler
    return () => {
      if (moduleKeys.current === handler) moduleKeys.current = null
    }
  }, [active])

  // ---------- touchpad ----------

  const [swipe, setSwipe] = useState(0)
  const roads = useRef({ back: canBack, forward: canForward, goBack, goForward })
  roads.current = { back: canBack, forward: canForward, goBack, goForward }
  /** One swipe, one page: what rolls on after it mustn't move the next page too. */
  const swiped = useRef({ go: 0, last: 0 })
  useEffect(
    () =>
      window.facet.browser.onSwipe((v) => {
        if (v.webContentsId !== wcId) return
        const now = Date.now()
        const { go, last } = swiped.current
        swiped.current.last = now
        if (go && (now - last < 250 || now - go < 600)) return
        swiped.current.go = 0
        const { back, forward, goBack, goForward } = roads.current
        const can = v.amount < 0 ? back : forward
        if (!v.go || !can) return setSwipe(can && !v.go ? v.amount : 0)
        setSwipe(v.amount)
        swiped.current.go = now
        setTimeout(() => setSwipe(0), 260)
        if (v.go === 'back') goBack()
        else goForward()
      }),
    [wcId]
  )
  const zoomRef = useRef({ step: zoomStep, set: setZoomLevel, zoom })
  zoomRef.current = { step: zoomStep, set: setZoomLevel, zoom }
  useEffect(() => {
    let target = 0 // where the fingers are, while they move
    let frame = 0
    let end: ReturnType<typeof setTimeout> | undefined
    const off = window.facet.browser.onZoomStep((v) => {
      if (v.webContentsId !== wcId) return
      if (v.dir) return zoomRef.current.step(v.dir)
      target = Math.max(ZOOM_STEPS[0], Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], (target || zoomRef.current.zoom) * Math.exp(-Math.max(-50, Math.min(50, v.pinch ?? 0)) / 100)))
      clearTimeout(end)
      end = setTimeout(() => (target = 0), 300)
      frame ||= requestAnimationFrame(() => {
        frame = 0
        // Close to 100 % is 100 %.
        const z = Math.abs(target - 1) < 0.05 ? 1 : Math.round(target * 100) / 100
        if (target && z !== zoomRef.current.zoom) zoomRef.current.set(z)
      })
    })
    return () => {
      off()
      clearTimeout(end)
      cancelAnimationFrame(frame)
    }
  }, [wcId])

  // ---------- find in page ----------

  const runFind = (text: string, forward = true, findNext = false): void => {
    if (!view || !ready) return
    if (!text) {
      view.stopFindInPage('clearSelection')
      setFind((f) => ({ ...f, active: 0, total: 0 }))
      return
    }
    view.findInPage(text, { forward, findNext })
  }

  const translate = (on: boolean): void => {
    if (wcId === null) return
    if (!on) {
      setTranslated(false)
      setNote(null)
      void window.facet.browser.pageTool(wcId, 'original')
      return
    }
    const page = pageCount.current
    setNote({ text: 'Translating this page…' })
    void window.facet.browser.pageTool(wcId, 'translate').then((why) => {
      if (page !== pageCount.current) return setNote(null) // you went on to another page
      setTranslated(!why)
      setNote(why ? { text: why } : { text: 'Translated by Google.', original: true })
    })
  }

  const screenshot = (): void => {
    if (wcId !== null) void window.facet.browser.pageTool(wcId, 'screenshot').then((why) => setNote({ text: why || 'Screenshot copied, and saved in Pictures › Auralis.' }))
  }

  const closeFind = (): void => {
    view?.stopFindInPage('keepSelection')
    setFind({ open: false, text: '', active: 0, total: 0 })
  }

  const onIe = (e: IeEvent): void => {
    if (e.type === 'state') {
      setNav({ back: e.back, forward: e.forward })
      setLoading(e.loading)
      setTabMeta(tabId, { loading: e.loading })
      // about:blank and IE's own error pages (res:) aren't the site: keep showing its address.
      if (/^https?:/.test(e.url)) {
        setUrl(e.url)
        setTabMeta(tabId, { current: e.url })
      }
    } else if (e.type === 'title') {
      setTabMeta(tabId, { title: e.title || hostOf(urlRef.current) })
      if (/^https?:/.test(urlRef.current)) window.facet.browser.addVisit({ url: urlRef.current, title: e.title, favicon: faviconRef.current })
    } else if (e.type === 'newtab') useStore.getState().openTab({ url: e.url })
    else if (e.type === 'blocked') {
      const web = /^https?:/i.test(e.url)
      setNote({ text: web ? `This page wanted to open ${hostOf(e.url)}, which isn't allowed in Internet Explorer mode.` : "This page wanted to open something that isn't a web page. It was blocked.", url: web ? e.url : undefined })
    } else if (e.type === 'filled') signInNote(e.ok, e.name)
    else if (e.type === 'ended') setLoading(false)
  }

  if (!tab) return null
  const showPage = src !== '' && !asleep
  const canBookmark = !isPrivate && !ie && /^https?:/.test(url)

  return (
    <div className={`browser${isPrivate ? ' private' : ''}${ie ? ' ie' : showPage ? ' on-page' : ''}`}>
      {/* A page doesn't tell when the pointer moves from the bar straight onto it; this sheet over the page does. */}
      {onBar && showPage && !ie && <div className="bar-sheet" />}
      <div className={`browser-toolbar${onBar ? ' open' : ''}`} onMouseEnter={() => setOnBar(true)} onMouseLeave={() => setOnBar(false)}>
        <button className="tool-btn" disabled={!canBack} onClick={goBack} title="Back (Alt+Left)" aria-label="Back">
          <ArrowLeft size={17} />
        </button>
        <button className="tool-btn" disabled={!canForward} onClick={goForward} title="Forward (Alt+Right)" aria-label="Forward">
          <ArrowRight size={17} />
        </button>
        {loading ? (
          <button className="tool-btn" onClick={() => (ie ? ieGo('stop') : view?.stop())} title="Stop" aria-label="Stop loading">
            <X size={17} />
          </button>
        ) : (
          <button className="tool-btn" disabled={!showPage} onClick={() => (ie ? ieGo('reload') : reload())} title="Reload (Ctrl+R)" aria-label="Reload">
            <RotateCw size={16} />
          </button>
        )}

        <Omnibox
          ref={omniRef}
          url={showPage || asleep ? url : ''}
          isPrivate={isPrivate}
          route={route}
          engine={engine}
          bookmarked={bookmarked}
          canBookmark={canBookmark}
          certAccepted={certAccepted}
          zoom={zoom}
          onNavigate={navigate}
          onToggleBookmark={toggleBookmark}
          onResetZoom={() => setZoomLevel(1)}
        />

        <IeButton url={showPage ? url : ''} route={route} />
        {!isPrivate && <ConnectionButton />}
        {!ie && <ShieldButton url={url} blocked={blocked} onReload={() => reload()} />}
        {active && route === 'normal' && <ExtensionButtons />}
        {!ie && <ToolsButton url={showPage ? url : ''} wcId={showPage && ready ? wcId : null} isPrivate={isPrivate} translated={translated} onTranslate={translate} onScreenshot={screenshot} onNote={(text) => setNote({ text })} />}
        {active && <DownloadsButton forceOpen={downloadsOpen} onClosed={() => setDownloadsOpen(false)} />}
      </div>

      {loading && <div className="browser-progress" />}

      {permissions.map((p) => (
        <div key={p.id} className="permission-bar" role="alert">
          <span>
            <strong>{hostOf(p.origin) || p.origin}</strong> wants to use your {p.permission}.
          </span>
          <button className="btn" onClick={() => answer(p.id, false)}>
            Block
          </button>
          <button className="btn primary" onClick={() => answer(p.id, true)}>
            Allow
          </button>
        </div>
      ))}

      {note && (
        <div className="permission-bar" role="status">
          <span>{note.text}</span>
          {note.url && (
            <button className="btn primary" onClick={() => (useStore.getState().openTab({ url: note.url }), setNote(null))}>
              Open in a new tab
            </button>
          )}
          {note.original && (
            <button className="btn" onClick={() => translate(false)}>
              Show the original
            </button>
          )}
          <button className="btn" onClick={() => setNote(null)}>
            Close
          </button>
        </div>
      )}

      {route === 'normal' && !ie && storeExtension(url) && <StoreBar id={storeExtension(url)} />}

      <div className="browser-page">
        {showPage && ie ? (
          <IeView tabId={tabId} url={url} route={route} active={active} onEvent={onIe} />
        ) : showPage ? (
          <webview key={route} ref={setView as unknown as React.Ref<HTMLElement>} src={src} partition={PARTITION[route]} className="webview" {...({ allowpopups: 'true' } as object)} />
        ) : asleep ? (
          <div className="page-message">This tab is asleep to save memory.</div>
        ) : (
          <StartPage isPrivate={isPrivate} route={route} engine={engine} active={active} onNavigate={navigate} />
        )}

        {find.open && (
          <div className="find-bar">
            <input
              ref={findRef}
              value={find.text}
              placeholder="Find in page"
              aria-label="Find in page"
              spellCheck={false}
              onChange={(e) => {
                setFind((f) => ({ ...f, text: e.target.value }))
                runFind(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runFind(find.text, !e.shiftKey, true)
                else if (e.key === 'Escape') closeFind()
              }}
            />
            <span className="find-count">{find.text ? `${find.active}/${find.total}` : ''}</span>
            <button className="icon-btn" aria-label="Previous match" onClick={() => runFind(find.text, false, true)}>
              <ChevronUp size={15} />
            </button>
            <button className="icon-btn" aria-label="Next match" onClick={() => runFind(find.text, true, true)}>
              <ChevronDown size={15} />
            </button>
            <button className="icon-btn" aria-label="Close find bar" onClick={closeFind}>
              <X size={15} />
            </button>
          </div>
        )}

        {error && !crashed && isCertError(error.code) ? (
          <CertWarning
            wcId={wcId}
            url={error.url}
            code={error.code}
            onAccepted={() => {
              const target = error.url
              setError(null)
              view?.loadURL(target).catch(() => undefined)
            }}
            onBack={() => {
              if (canBack) goBack()
              else setError(null)
            }}
          />
        ) : error && !crashed && usesTor ? (
          <TorProblem url={error.url} text={error.text} onRetry={() => reload()} />
        ) : error && !crashed && isProxyError(error.code) ? (
          <ProxyProblem key={navCount} url={error.url} route={route} text={`${error.text} (${error.code})`} onRetry={() => reload()} />
        ) : error && !crashed ? (
          <PageProblem key={navCount} wcId={wcId} url={error.url} code={error.code} text={error.text} onRetry={() => reload()} onOpen={navigate} />
        ) : crashed && (
          <div className="page-error">
            <TriangleAlert size={34} />
            <h2>This page crashed</h2>
            <p className="setting-hint">Something went wrong while showing this page.</p>
            <button className="btn primary" onClick={() => reload()}>
              Try again
            </button>
          </div>
        )}

        {swipe !== 0 && (
          <div className={`swipe-hint ${swipe < 0 ? 'back' : 'forward'}${Math.abs(swipe) === 1 ? ' go' : ''}`} style={{ '--swipe': Math.abs(swipe) } as React.CSSProperties} aria-hidden="true">
            {swipe < 0 ? <ArrowLeft size={20} /> : <ArrowRight size={20} />}
          </div>
        )}

        {hoverUrl && <div className="status-bubble">{hoverUrl}</div>}
      </div>
    </div>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
