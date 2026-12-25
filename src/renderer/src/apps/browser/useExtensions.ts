import { useEffect, useState } from 'react'
import type { ExtensionInfo } from '@shared/browser'

/** The installed extensions, kept up to date. */
export function useExtensions(): ExtensionInfo[] {
  const [list, setList] = useState<ExtensionInfo[]>([])
  useEffect(() => {
    let live = true
    const read = (): void => void window.facet.browser.extensions().then((v) => live && setList(v))
    read()
    const off = window.facet.browser.onExtensionsChanged(read)
    return () => {
      live = false
      off()
    }
  }, [])
  return list
}
