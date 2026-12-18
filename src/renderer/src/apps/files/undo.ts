import type { OpResult } from '@shared/fs'
import { moveTags } from './tags'

/** Moves items back and takes their tags along. */
async function putBack(pairs: [string, string][]): Promise<OpResult> {
  const r = await window.facet.vexa.moveBack(pairs)
  if (r.ok) moveTags(pairs.map(([a, b]) => [b, a]))
  return r
}

/**
 * Ctrl+Z in Vexa: the last file changes of this window, newest last (rename, move, copy, new folder or file,
 * shortcuts, Recycle Bin). Each knows how to put things back. Permanent deletes and replaced files can't be undone,
 * so they aren't recorded.
 */

export interface UndoStep {
  /** "Move 3 items", "Rename “a.txt”". */
  label: string
  undo(): Promise<OpResult>
}

const MAX = 50
const steps: UndoStep[] = []
const listeners = new Set<() => void>()

const items = (n: number): string => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

export function pushUndo(step: UndoStep): void {
  steps.push(step)
  if (steps.length > MAX) steps.shift()
  listeners.forEach((l) => l())
}

export const lastUndo = (): UndoStep | undefined => steps[steps.length - 1]

/** Undoes the newest step; null when there's nothing to undo. */
export async function undoLast(): Promise<{ label: string; result: OpResult } | null> {
  const step = steps.pop()
  if (!step) return null
  listeners.forEach((l) => l())
  return { label: step.label, result: await step.undo() }
}

/** What can be undone, newest first. */
export const undoHistory = (): string[] => steps.map((x) => x.label).reverse()

export function onUndoChange(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Records what a finished operation did, from its result. */
export const record = {
  moved(pairs: [string, string][] | undefined, verb = 'Move'): void {
    if (!pairs?.length) return
    moveTags(pairs)
    pushUndo({ label: `${verb} ${items(pairs.length)}`, undo: () => putBack(pairs) })
  },
  renamed(from: string, to: string): void {
    const name = from.split(/[\\/]/).pop()
    moveTags([[from, to]])
    pushUndo({ label: `Rename “${name}”`, undo: () => putBack([[from, to]]) })
  },
  /** Copies, new folders and files, shortcuts: undo sends them to the Recycle Bin. */
  created(paths: string[] | undefined, what: string): void {
    if (paths?.length) pushUndo({ label: what, undo: () => window.facet.fs.trash(paths) })
  },
  trashed(paths: string[]): void {
    if (paths.length) pushUndo({ label: `Delete ${items(paths.length)}`, undo: () => window.facet.vexa.untrash(paths) })
  }
}
