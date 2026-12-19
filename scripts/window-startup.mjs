import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import process from 'node:process'

export async function stopFailedStartup(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    try {
      await promisify(execFile)(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 })
      return
    } catch { /* Fall back to terminating this exact child. */ }
  }
  child.kill()
}

export function waitForLauncher(child, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error('The new-window launcher timed out')), timeoutMs)
    child.once('error', error => { globalThis.clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => {
      globalThis.clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`The new-window launcher failed (code ${code}, signal ${signal}). See launch-error.log in the project folder.`))
    })
  })
}

/** A private receipt proves the launched process displayed and initialized its window. */
export async function createStartupMonitor(timeoutMs = 30000) {
  const directory = await mkdtemp(join(tmpdir(), 'spark-window-startup-'))
  const file = join(directory, 'result.json')
  const token = randomUUID()
  return {
    env: { SPARK_STARTUP_FILE: file, SPARK_STARTUP_TOKEN: token },
    async wait(child) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        let receipt
        try { receipt = JSON.parse(await readFile(file, 'utf8')) }
        catch (error) {
          if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
        }
        if (receipt?.pid === child.pid && receipt.token === token) {
          if (receipt.error) throw new Error(`Application startup failed: ${receipt.error}`)
          if (receipt.ready === true) return
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`Electron exited before its window was ready (code ${child.exitCode}, signal ${child.signalCode})`)
        }
        await delay(50)
      }
      throw new Error(`The application did not confirm a visible, initialized window within ${timeoutMs / 1000}s`)
    },
    async dispose() { await rm(directory, { recursive: true, force: true }) }
  }
}
