import type { WebContents } from 'electron'
import { cleanTemplate, SITE_SEARCHES, siteHost } from '@shared/browser'
import { getSettings, updateSettings } from '../settings'

/**
 * Sites that offer their own search say so in their page (OpenSearch, as Firefox reads it). Auralis remembers those you
 * visit in normal tabs, so you can search in them from the address bar. Only the site itself is asked, once.
 */
const asked = new Set<string>()

const FIND = `(() => { const l = document.querySelector('link[rel~=search][type="application/opensearchdescription+xml"][href]'); return l ? l.href : '' })()`

export async function learnSiteSearch(wc: WebContents): Promise<void> {
  const url = wc.getURL()
  const host = siteHost(url)
  if (!host || !url.startsWith('https:') || asked.has(host)) return
  asked.add(host)
  if ([...SITE_SEARCHES, ...getSettings().siteSearches].some((s) => s.host === host || host.endsWith(`.${s.host}`))) return
  const href = String(await wc.executeJavaScriptInIsolatedWorld(996, [{ code: FIND }]))
  // Its own description only: not one from another site.
  if (!href.startsWith('https:') || siteHost(href) !== host) return
  const res = await wc.session.fetch(href, { credentials: 'omit', signal: AbortSignal.timeout(8000) })
  if (!res.ok || Number(res.headers.get('content-length')) > 100_000) return
  const xml = (await res.text()).slice(0, 100_000)
  // The words go into the address itself, or into parameters listed inside <Url>.
  const [, tag = '', inner = ''] = [...xml.matchAll(/<(?:\w+:)?Url\s([^>]*[^/>])(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Url>)/gi)].find(([, a]) => /type=["']text\/html["']/i.test(a) && !/method=["']post["']/i.test(a)) ?? []
  const text = (s = ''): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&')
  const params = [...inner.matchAll(/<(?:\w+:)?Param\s[^>]*>/gi)].map(([p]) => `${encodeURIComponent(text(/name=["']([^"']+)["']/i.exec(p)?.[1]))}=${text(/value=["']([^"']*)["']/i.exec(p)?.[1])}`)
  const address = text(/template=["']([^"']+)["']/i.exec(tag)?.[1])
  const full = params.length ? `${address}${address.includes('?') ? '&' : '?'}${params.join('&')}` : address
  const template = cleanTemplate(full.replace(/\{searchTerms\??\}/g, '%s').replace(/\{[^}]*\?\}/g, ''))
  if (!template || siteHost(template) !== host) return
  const name = text(/<(?:\w+:)?ShortName>([^<]{1,60})</i.exec(xml)?.[1]).trim() || host
  updateSettings({ siteSearches: [...getSettings().siteSearches, { host, name, url: template, learned: true }] })
}
