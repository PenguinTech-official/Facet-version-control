import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppWindow, Bug, Moon, RotateCw, Search, Settings as SettingsIcon, Sun } from 'lucide-react'
import { APPS, SUITE_APPS } from '@shared/types'
import { useStore, type Command } from '../store'

/** Scores how well `query` matches `text` as an in-order subsequence; higher is better, -1 is no match. */
function fuzzy(query: string, text: string): number {
  if (!query) return 0
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  const direct = t.indexOf(q)
  if (direct >= 0) return 1000 - direct * 2 - t.length * 0.1
  let score = 0
  let ti = 0
  let streak = 0
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found < 0) return -1
    streak = found === ti ? streak + 1 : 0
    score += 10 + streak * 5 - (found - ti)
    ti = found + 1
  }
  return score
}

function useCommands(): Command[] {
  const appCommands = useStore((s) => s.appCommands)
  const launch = useStore((s) => s.launch)
  const theme = useStore((s) => s.settings.theme)

  return useMemo(() => {
    const s = useStore.getState()
    const cmds: Command[] = [...appCommands]
    if (launch.app === 'browser' || launch.app === 'files') {
      cmds.push({ id: 'new-window', label: 'New window', group: 'Window', icon: AppWindow, shortcut: 'Ctrl N', run: () => window.facet.openWindow() })
    }
    for (const id of SUITE_APPS) {
      if (id === launch.app) continue
      cmds.push({ id: `app-${id}`, label: `Open ${APPS[id].name} (${APPS[id].kind.toLowerCase()})`, group: 'Facet apps', icon: AppWindow, run: () => window.facet.openApp(id) })
    }
    cmds.push(
      { id: 'settings', label: 'Open settings', group: 'Facet', icon: SettingsIcon, shortcut: 'Ctrl ,', run: () => s.setSettingsOpen(true) },
      {
        id: 'theme',
        label: theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme',
        group: 'Facet',
        icon: theme === 'light' ? Moon : Sun,
        run: () => s.updateSettings({ theme: theme === 'light' ? 'dark' : 'light' })
      },
      { id: 'reload', label: 'Reload window', group: 'Window', icon: RotateCw, run: () => window.facet.windowControl('reload') },
      { id: 'devtools', label: `Toggle developer tools for ${APPS[launch.app].name}`, group: 'Window', icon: Bug, run: () => window.facet.windowControl('toggle-devtools') }
    )
    return cmds
  }, [appCommands, launch, theme])
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen)
  const setPalette = useStore((s) => s.setPalette)
  const commands = useCommands()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const results = useMemo(() => {
    if (!query.trim()) return commands
    return commands
      .map((c) => ({ c, score: fuzzy(query.trim(), c.label) }))
      .filter((r) => r.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.c)
  }, [commands, query])

  useEffect(() => {
    if (open) {
      setQuery('')
      setIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  useEffect(() => setIndex(0), [query])

  useEffect(() => {
    listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  if (!open) return null

  const run = (cmd: Command | undefined): void => {
    if (!cmd) return
    setPalette(false)
    cmd.run()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(i + 1, results.length - 1))
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(i - 1, 0))
    else if (e.key === 'Enter') run(results[index])
    else if (e.key === 'Escape') setPalette(false)
    else return
    e.preventDefault()
  }

  let lastGroup = ''
  return (
    <div className="palette-backdrop" onMouseDown={() => setPalette(false)}>
      <div className="palette" role="dialog" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={16} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Type a command or tab name"
            aria-label="Command"
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef} role="listbox">
          {results.length === 0 && <div className="palette-empty">No matching commands</div>}
          {results.map((cmd, i) => {
            const showGroup = !query && cmd.group !== lastGroup
            lastGroup = cmd.group
            const Icon = cmd.icon
            return (
              <div key={cmd.id}>
                {showGroup && <div className="palette-group">{cmd.group}</div>}
                <div
                  role="option"
                  aria-selected={i === index}
                  data-selected={i === index}
                  className={`palette-item${i === index ? ' selected' : ''}`}
                  onMouseMove={() => i !== index && setIndex(i)}
                  onClick={() => run(cmd)}
                >
                  <Icon size={16} />
                  <span>{cmd.label}</span>
                  {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
