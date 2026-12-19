import { renameSync, rmSync, writeFileSync } from 'node:fs'

const file = process.env.SPARK_STARTUP_FILE
const token = process.env.SPARK_STARTUP_TOKEN
delete process.env.SPARK_STARTUP_FILE
delete process.env.SPARK_STARTUP_TOKEN
let reported = false

/** Do not pass the launcher's one-shot receipt to terminal sessions or later windows. */
export function reportStartup(error?: string) {
  if (reported) return
  reported = true
  if (!file || !token) return
  const temporary = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ pid: process.pid, token, ready: !error, error }), { flag: 'wx' })
    renameSync(temporary, file)
  } catch { /* The launcher may already have timed out or exited. */ }
  finally { try { rmSync(temporary, { force: true }) } catch { /* Best effort. */ } }
}
