import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { LIBRARY_KEY, MAX_LIBRARY_LENGTH } from '../src/presets/library'

export const preferenceKeys = ['spark.theme', 'spark.fontSize', 'spark.zoom', 'spark.cwd', 'spark.lastPackId', 'spark.manager', 'spark.reviewMonitor', 'spark.geminiModel', 'spark.geminiArgs', 'spark.workspaceSkin'] as const

/** Separate atomic files keep concurrent windows from overwriting unrelated settings. */
export class Preferences {
  readonly directory: string

  constructor(userData: string) {
    this.directory = join(userData, 'app-preferences')
    mkdirSync(this.directory, { recursive: true })
  }

  private file(key: string) {
    if (!(preferenceKeys as readonly string[]).includes(key)) throw new Error('Unknown preference')
    return join(this.directory, `${key}.json`)
  }

  getItem(key: string): string | null {
    const file = this.file(key)
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
      return typeof value === 'string' ? value : null
    } catch { return null }
  }

  setItem(key: string, value: string | null) {
    const file = this.file(key)
    if (value !== null && (typeof value !== 'string' || value.length > (key === LIBRARY_KEY ? MAX_LIBRARY_LENGTH : 32768))) throw new Error('Invalid preference')
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify(value), { flag: 'wx' })
      renameSync(temporary, file)
    } finally { rmSync(temporary, { force: true }) }
  }

  async importLegacy(read: () => Promise<Record<string, string | null>>) {
    const marker = join(this.directory, 'legacy-imported')
    const lock = join(this.directory, 'legacy-import.lock')
    const deadline = Date.now() + 8000
    while (!existsSync(marker)) {
      let fd: number
      try { fd = openSync(lock, 'wx') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        try {
          const pid = Number(readFileSync(lock, 'utf8'))
          if (Number.isInteger(pid) && pid > 0) {
            try { process.kill(pid, 0) }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ESRCH') { rmSync(lock, { force: true }); continue }
            }
          } else if (Date.now() - statSync(lock).mtimeMs > 8000) {
            // Recover a crash between creating the lock and writing its owner PID.
            rmSync(lock, { force: true })
            continue
          }
        } catch { /* The owner may be creating or releasing the lock. */ }
        if (Date.now() >= deadline) throw new Error('Legacy preference import is busy', { cause: error })
        await delay(50)
        continue
      }
      try {
        writeFileSync(fd, String(process.pid))
        if (existsSync(marker)) return
        const legacy = await read()
        for (const key of preferenceKeys) {
          // A null file is an intentional deletion, not an invitation to restore old data.
          if (!existsSync(this.file(key)) && typeof legacy[key] === 'string') this.setItem(key, legacy[key])
        }
        writeFileSync(marker, '1')
      } finally {
        closeSync(fd)
        rmSync(lock, { force: true })
      }
      return
    }
  }
}
