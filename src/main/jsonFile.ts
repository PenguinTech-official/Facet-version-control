import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * A JSON file in the user data folder with debounced, atomic writes.
 * Call `flush()` before quitting so pending changes are not lost.
 */
export class JsonFile<T> {
  private timer: NodeJS.Timeout | null = null
  private readonly path: string

  constructor(
    name: string,
    private readonly serialize: () => T,
    private readonly delay = 1000
  ) {
    this.path = join(app.getPath('userData'), name)
    JsonFile.all.add(this)
  }

  static readonly all = new Set<JsonFile<unknown>>()

  static flushAll(): void {
    for (const f of JsonFile.all) f.flush()
  }

  read(): unknown {
    try {
      if (existsSync(this.path)) return JSON.parse(readFileSync(this.path, 'utf8'))
    } catch (err) {
      console.warn(`[store] could not read ${this.path}:`, err)
    }
    return undefined
  }

  save(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), this.delay)
  }

  flush(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path + '.tmp', JSON.stringify(this.serialize()))
      renameSync(this.path + '.tmp', this.path)
    } catch (err) {
      console.error(`[store] could not save ${this.path}:`, err)
    }
  }
}
