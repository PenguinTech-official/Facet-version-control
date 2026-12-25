import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { PageProblem as Found } from '@shared/browser'

interface Reason {
  title: string
  /** What happened. */
  what: string
  /** What you can do. */
  help: string
}

const SITE = "The problem is on the site's side, so other browsers can't open it either. Try later, or tell the site."
const NET = 'Check your Wi-Fi or cable, and whether other sites open.'

/** Chromium's error codes in plain words. */
function reason(code: number, host: string): Reason {
  switch (code) {
    case -106:
      return { title: "You're offline", what: "This PC isn't connected to the internet.", help: NET }
    case -105:
    case -137:
      return { title: "This site can't be found", what: `There is no server with the name ${host}, or your network couldn't look it up.`, help: 'Check the address for typing mistakes. If other sites do not open either, check your connection.' }
    case -803:
    case -800:
    case -802:
      return { title: "This site can't be looked up", what: 'The service that finds addresses (DNS) did not answer properly.', help: `${NET} You can also turn Secure DNS off in Settings, Privacy.` }
    case -102:
      return { title: 'The site refused the connection', what: `${host} exists, but nothing accepts visitors there.`, help: 'It may be down. For a device on your own network, check that it is on and that the port is right.' }
    case -7:
    case -118:
      return { title: 'The site takes too long to answer', what: `${host} didn't answer in time.`, help: `It may be down or very busy, or a firewall stops it. ${NET}` }
    case -109:
    case -108:
      return { title: "The site can't be reached", what: `There is no way to ${host} from your network.`, help: 'For a device at home, check that it is on and on the same network. For a work site, you may need its VPN.' }
    case -100:
    case -101:
    case -324:
      return { title: 'The site broke off the connection', what: `${host} answered, but closed the connection before sending the page.`, help: 'Try again. If it keeps happening, the site, a firewall or an antivirus program is stopping it.' }
    case -21:
      return { title: 'Your network changed', what: 'The connection switched while the page was loading.', help: 'Try again.' }
    case -138:
    case -10:
      return { title: 'Something on this PC blocks it', what: 'Windows, a firewall or an antivirus program refused the connection.', help: 'Allow Facet in that program.' }
    case -113:
      return { title: "No secure connection is possible", what: `${host} and Auralis have no encryption method in common. Auralis supports all that are considered safe today.`, help: SITE }
    case -107:
    case -117:
      return { title: 'The secure connection failed', what: `${host} answered in a way that isn't a proper secure connection.`, help: `It may not support https at this address. ${SITE}` }
    case -110:
    case -116:
      return { title: 'The site wants a certificate from you', what: `${host} only lets in visitors with a personal certificate.`, help: 'Ask the people who run the site.' }
    case -310:
      return { title: 'The site keeps sending you around', what: 'It forwards from one address to another without end.', help: 'Often its cookies are the cause: clear them in Settings, or try a private window.' }
    case -20:
    case -27:
      return { title: 'This page is blocked', what: code === -20 ? 'The adblocker or an extension stopped it.' : "The site doesn't allow its page to open this way.", help: code === -20 ? 'If you trust the site, allow it with the shield on the address bar.' : 'Try opening it from the site itself.' }
    case -6:
      return { title: "The file isn't there", what: 'It may have been moved, renamed or deleted.', help: 'Check the address.' }
    case -300:
    case -302:
      return { title: "This isn't an address Auralis can open", what: 'The address is written wrong, or belongs to another program.', help: 'Check it for typing mistakes.' }
    case -312:
      return { title: 'This port is not for web pages', what: 'Browsers block it, because pages could misuse it to reach other services.', help: 'Check the number after the colon in the address.' }
    case -320:
    case -337:
    case -356:
      return { title: "The site's answer makes no sense", what: `${host} sent something a browser can't read.`, help: SITE }
    default:
      return { title: "This page couldn't load", what: `Something went wrong while opening ${host || 'it'}.`, help: 'Try again. The code below says more if you look it up.' }
  }
}

/** Shown instead of a page that didn't open: what happened, why, and what you can do. */
export function PageProblem({ wcId, url, code, text, onRetry, onOpen }: { wcId: number | null; url: string; code: number; text: string; onRetry(): void; onOpen(url: string): void }) {
  const [found, setFound] = useState<Found>({})
  useEffect(() => {
    let live = true
    setFound({})
    if (wcId !== null) void window.facet.browser.pageProblem(wcId, url, code).then((v) => live && setFound(v))
    return () => {
      live = false
    }
  }, [wcId, url, code])
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    /* the text below still helps */
  }
  const r = reason(code, host)
  return (
    <div className="page-error" role="alert">
      <TriangleAlert size={34} />
      <h2>{r.title}</h2>
      <p className="page-error-why">{r.what}</p>
      {found.why && <p className="page-error-why found">{found.why}</p>}
      <p className="setting-hint page-error-why">{found.better ? 'You can open the working address instead.' : r.help}</p>
      <div className="btn-row">
        {found.better && (
          <button className="btn primary" onClick={() => onOpen(found.better!)}>
            Open {new URL(found.better).hostname}
          </button>
        )}
        <button className={`btn${found.better ? '' : ' primary'}`} onClick={onRetry}>
          Try again
        </button>
      </div>
      <p className="page-error-url">
        {url}
        <br />
        {text.replace(/^net::/, '')} ({code})
      </p>
    </div>
  )
}
