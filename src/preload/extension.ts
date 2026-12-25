import { contextBridge, ipcRenderer } from 'electron'

/**
 * What electron-chrome-extensions leaves out for VPN extensions: chrome.proxy, the sign-in to their servers
 * (webRequest.onAuthRequired) and the WebRTC setting. Runs in extensions' own pages and background scripts only, once
 * before the library (which seals `chrome`) and once after it (which replaces `privacy` and `webRequest`).
 */
if (process.type === 'service-worker' || location.href.startsWith('chrome-extension://')) {
  const call = (id: string, name: string, args: unknown[]): Promise<unknown> => ipcRenderer.invoke('crx-msg', id, name, ...args)
  const listen = (id: string, name: string, heard: (args: unknown[]) => void): void => {
    ipcRenderer.send('crx-add-listener', id, name)
    ipcRenderer.on(`crx-${name}`, (_e, ...args) => heard(args))
  }
  contextBridge.executeInMainWorld({
    func: (call_: typeof call, listen_: typeof listen) => {
      type Fn = (...a: unknown[]) => unknown
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chrome = (globalThis as any).chrome
      const id: string | undefined = chrome?.runtime?.id
      if (!id) return
      const manifest = chrome.runtime.getManifest()
      const has = (p: string): boolean => (manifest.permissions ?? []).includes(p)

      const event = (name: string, run: (f: Fn, args: unknown[]) => void = (f, args) => void f(...args)) => {
        const fns = new Set<Fn>()
        let on = false
        return {
          addListener: (f: Fn) => {
            fns.add(f)
            if (on) return
            on = true
            listen_(id, name, (args) => fns.forEach((g) => run(g, args)))
          },
          removeListener: (f: Fn) => void fns.delete(f),
          hasListener: (f: Fn) => fns.has(f),
          hasListeners: () => fns.size > 0
        }
      }
      /** A setting with get, set and clear, answered as a promise or to a callback. */
      const setting = (name: string) => {
        const ask = (what: string) => (details: unknown, done?: Fn) => {
          const answer = call_(id, `${name}.${what}`, [details])
          if (!done) return answer
          answer.then(
            (v) => done(v),
            () => done()
          )
          return undefined
        }
        return { get: ask('get'), set: ask('set'), clear: ask('clear'), onChange: event(`${name}.onChange`) }
      }

      // Chromium has a chrome.proxy here too, but refuses to let anyone use it.
      if (has('proxy') && !Object.isFrozen(chrome)) {
        Object.defineProperty(chrome, 'proxy', {
          value: { settings: setting('proxy.settings'), onProxyError: event('proxy.onProxyError') },
          enumerable: true,
          configurable: true
        })
      }
      if (!Object.isFrozen(chrome)) return // the library still comes

      // Chromium offers the same as `browser` as well, but the library only completes `chrome`. Extensions that prefer
      // `browser` (Proton VPN) would miss tabs.create and more.
      const g = globalThis as { browser?: unknown }
      if (g.browser && g.browser !== chrome) Object.defineProperty(g, 'browser', { value: chrome, configurable: true, writable: true, enumerable: true })

      // Some pop-ups (Proton VPN's) close themselves a moment after asking for access, unless the answer is there at once.
      // They'd be gone before they can go on: closing waits for the answer. Then they open their sign-in page and close in
      // the same moment, and the page would get lost: closing waits for tabs and windows on their way too.
      if (typeof window === 'object' && chrome.permissions?.request) {
        const request: Fn = chrome.permissions.request
        const shut = window.close.bind(window)
        const opening = new Set<Promise<unknown>>()
        for (const api of [chrome.tabs, chrome.windows]) {
          const create: Fn | undefined = api?.create
          if (!create || Object.isFrozen(api)) continue
          api.create = (details: unknown, done?: Fn) => {
            const made = Promise.resolve(create(details))
            const over: Promise<unknown> = made.catch(() => undefined).then(() => opening.delete(over))
            opening.add(over)
            if (!done) return made
            void made.then(done, () => done())
            return undefined
          }
        }
        const close = (): void => {
          if (!opening.size) return shut()
          const late = new Promise((r) => setTimeout(r, 5000))
          void Promise.race([Promise.all(opening), late]).then(shut)
        }
        let open = 0
        let wanted = false
        window.close = () => {
          if (open) wanted = true
          else close()
        }
        chrome.permissions.request = (want: unknown, done?: Fn) => {
          open++
          const answer = Promise.resolve(request(want)).then((yes) => {
            open--
            if (wanted && !yes) setTimeout(close, 50)
            wanted = false
            return yes === true
          })
          if (!done) return answer
          void answer.then(done)
          return undefined
        }
      }
      if (has('privacy') && chrome.privacy?.network) chrome.privacy.network.webRTCIPHandlingPolicy = setting('privacy.webRTC')
      if (has('webRequestAuthProvider') && chrome.webRequest) {
        chrome.webRequest.onAuthRequired = event('webRequest.onAuthRequired', (f, [details]) => {
          let said = false
          const answer = (v: unknown): void => {
            if (said || !v) return
            said = true
            void call_(id, 'webRequest.authAnswer', [(details as { requestId: string }).requestId, v])
          }
          const r = f(details, answer)
          if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(answer, () => undefined)
          else answer(r)
        })
      }
    },
    args: [call, listen]
  })
}
