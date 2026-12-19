import { app } from 'electron'
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Lifecycle metadata only: no terminal output, prompts or environment values. */
export function reportLifecycle(phase: string, detail?: string) {
  const record = JSON.stringify({ time: new Date().toISOString(), pid: process.pid, version: app.getVersion(), phase, detail })
  try {
    const file = join(app.getPath('userData'), 'lifecycle.log')
    if (existsSync(file) && statSync(file).size > 128 * 1024) renameSync(file, `${file}.previous`)
    appendFileSync(file, record + '\n', 'utf8')
  } catch { /* Diagnostics must not prevent shutdown. */ }
  console.log(`[lifecycle] ${record}`)
}
