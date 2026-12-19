import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { buildApp, isBuildCurrent } from './build-cache.mjs'
import { createStartupMonitor, stopFailedStartup } from './window-startup.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const silent = process.argv.includes('--silent')
let monitor
let child
let windowReady = false

try {
  const electron = process.env.SPARK_ELECTRON_EXECUTABLE || (await import('electron')).default
  if (!existsSync(electron)) throw new Error('Electron is missing. Run npm install first.')
  if (!isBuildCurrent(root)) {
    console.log('[launch] Updating application build...')
    await buildApp(root)
    if (!isBuildCurrent(root)) throw new Error('Sources changed during the build. Please launch again.')
  }

  monitor = await createStartupMonitor()
  const env = { ...process.env, ...monitor.env, NODE_ENV: 'production' }
  if (process.argv.includes('--manager')) env.SPARK_MANAGER_ONLY = '1'
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  delete env.SPARK_ELECTRON_EXECUTABLE
  const debug = process.argv.filter((arg) => /^--remote-debugging-port=\d+$/.test(arg))
  child = spawn(electron, [root, ...debug], {
    // Electron is a GUI executable. SW_HIDE can hide its first BrowserWindow too.
    cwd: root, env, windowsHide: false,
    detached: silent, stdio: silent ? 'ignore' : 'inherit'
  })
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  await monitor.wait(child)
  windowReady = true
  if (silent) child.unref()
  else if (child.exitCode !== null) process.exitCode = child.exitCode
  else child.once('exit', (code) => { process.exitCode = code ?? 1 })
} catch (error) {
  console.error('[launch]', error)
  try { writeFileSync(join(root, 'launch-error.log'), `${new Date().toISOString()}\n${error.stack ?? error}\n`) }
  catch (logError) { console.error('[launch] Could not write the startup log:', logError) }
  process.exitCode = 1
  if (!windowReady) await stopFailedStartup(child)
} finally {
  await monitor?.dispose()
}
