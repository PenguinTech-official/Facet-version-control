import { useEffect, useState } from 'react'
import { useStore } from '../store'

const BG = { dark: '#0d0d14', light: '#f6f6fa' }
const FG = { dark: '#e8e8f0', light: '#1c1c28' }

/** Applies theme, accent and motion settings to the document and the native title bar. */
export function useTheme(): void {
  const { theme, accent, reduceMotion } = useStore((s) => s.settings)
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)

  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => setSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const mode = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = mode
    root.style.setProperty('--accent', accent)
    root.toggleAttribute('data-reduce-motion', reduceMotion)
    window.facet.setTitleBar(BG[mode], FG[mode])
  }, [mode, accent, reduceMotion])
}
