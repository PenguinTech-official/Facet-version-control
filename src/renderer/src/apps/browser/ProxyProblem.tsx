import { useEffect, useRef, useState } from 'react'
import { Layers, Network } from 'lucide-react'
import type { ProxyTest, Route } from '@shared/browser'
import { useStore } from '../../store'
import { torLabel, useTorStatus } from './useTor'

/** Chromium's errors for a proxy that can't be used (and 407: it wants a sign-in). */
export const isProxyError = (code: number): boolean => [-111, -115, -120, -121, -127, -130, -136, -140, -336].includes(code)

/** What's wrong with the proxy and what to do about it. */
export function proxyText(t: ProxyTest): string {
  switch (t.state) {
    case 'direct':
      return 'Direct (no proxy)'
    case 'ok':
      return `Working through ${t.server} (${t.ms} ms)`
    case 'unreachable':
      return `Nothing answers at ${t.server}. Check the address and port, and that the proxy program or server is running.`
    case 'needsLogin':
      return `${t.server} needs a user name and password. Add them under Settings, Connection, Proxy sign-in.`
    case 'badLogin':
      return `${t.server} didn't accept the user name and password. Check them under Settings, Connection, Proxy sign-in.`
    case 'wrongType':
      return `${t.server} answered, but not as this type of proxy. Try another type (HTTP, HTTPS or SOCKS5).`
    case 'refused':
      return `${t.server} closed the connection. It may not allow this PC.`
    case 'blocked':
      return `${t.server} works, but it couldn't or wouldn't open this site.`
  }
}

/** A tab on Tor that couldn't load: how far Tor is, and the page opens by itself once it's connected. */
export function TorProblem({ url, text, onRetry }: { url: string; text: string; onRetry(): void }) {
  const tor = useTorStatus()
  const wasReady = useRef(tor.state === 'ready')
  useEffect(() => {
    if (tor.state === 'ready' && !wasReady.current) onRetry()
    wasReady.current = tor.state === 'ready'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tor.state])
  const starting = tor.state === 'starting'
  return (
    <div className="page-error">
      <Layers size={34} />
      <h2>{starting ? 'Connecting to Tor' : tor.state === 'ready' ? "This page couldn't load through Tor" : "Tor isn't connected"}</h2>
      <p className="setting-hint page-error-why" role="status">
        {starting ? `${tor.progress}% done. The page opens by itself when Tor is ready.` : tor.state === 'ready' ? `Some sites block Tor. (${text})` : `${torLabel(tor)}. Choose Through Tor in the toolbar to try again.`}
      </p>
      <p className="page-error-url">{url}</p>
      {!starting && (
        <button className="btn primary" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}

/** The page shown instead of a bare error code when the proxy is the reason a site doesn't open. */
export function ProxyProblem({ url, route, text, onRetry }: { url: string; route: Route; text: string; onRetry(): void }) {
  const [test, setTest] = useState<ProxyTest | null>(null)
  useEffect(() => {
    let live = true
    void window.facet.browser.proxyTest(url, route).then((t) => live && setTest(t))
    return () => {
      live = false
    }
  }, [url, route])
  const tor = test?.state === 'direct'
  return (
    <div className="page-error">
      <Network size={34} />
      <h2>{tor ? "This page couldn't load" : test?.state === 'blocked' ? "The proxy couldn't open this site" : "The proxy isn't working"}</h2>
      <p className="setting-hint page-error-why" role="status">
        {!test ? 'Checking the proxy…' : tor ? text : test.state === 'ok' ? 'The proxy answers now. Try again.' : proxyText(test)}
      </p>
      <p className="page-error-url">{url}</p>
      <div className="cert-actions">
        <button className="btn primary" onClick={onRetry}>
          Try again
        </button>
        {!tor && (
          <button className="btn" onClick={() => useStore.getState().setSettingsOpen(true)}>
            Proxy settings
          </button>
        )}
      </div>
    </div>
  )
}
