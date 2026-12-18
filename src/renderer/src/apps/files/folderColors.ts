import { useEffect, useState } from 'react'

/** Folder colours (option A: tinted folder icons). Kept in this computer's Vexa settings, by lower-case path. */

export const FOLDER_COLORS: { name: string; color: string }[] = [
  { name: 'Red', color: '#ef4444' },
  { name: 'Orange', color: '#f97316' },
  { name: 'Yellow', color: '#eab308' },
  { name: 'Green', color: '#22c55e' },
  { name: 'Teal', color: '#14b8a6' },
  { name: 'Blue', color: '#3b82f6' },
  { name: 'Purple', color: '#a855f7' },
  { name: 'Pink', color: '#ec4899' },
  { name: 'Grey', color: '#8b8b8b' }
]

const KEY = 'facet.vexa.folderColors'
const CHANGED = 'facet-folder-colors-changed'

function read(): Record<string, string> {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>) ?? {}
  } catch {
    return {}
  }
}

export function setFolderColor(paths: string[], color: string | null): void {
  const all = read()
  for (const p of paths) {
    if (color) all[p.toLowerCase()] = color
    else delete all[p.toLowerCase()]
  }
  localStorage.setItem(KEY, JSON.stringify(all))
  window.dispatchEvent(new Event(CHANGED))
}

/** Every folder colour, kept up to date (here and in other Vexa windows). */
export function useFolderColors(): Record<string, string> {
  const [all, setAll] = useState(read)
  useEffect(() => {
    const update = (): void => setAll(read())
    const onStorage = (e: StorageEvent): void => {
      if (e.key === KEY) update()
    }
    window.addEventListener(CHANGED, update)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHANGED, update)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return all
}
