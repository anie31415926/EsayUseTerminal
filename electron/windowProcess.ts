import { app } from 'electron'
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createStartupMonitor, stopFailedStartup, waitForLauncher } from '../scripts/window-startup.mjs'
import type { InstanceConfig } from '../src/shared/instances'

/** Chromium must never share a writable profile between independent main processes. */
export function isolateWindowRuntime(): () => void {
  const root = join(app.getPath('userData'), 'window-runtimes')
  mkdirSync(root, { recursive: true })
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = /^(\d+)-[a-f0-9-]{36}$/.exec(entry.name)
    if (!entry.isDirectory() || !match) continue
    try { process.kill(Number(match[1]), 0) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        try { rmSync(join(root, entry.name), { recursive: true, force: true }) } catch { /* Retry next launch. */ }
      }
    }
  }
  const directory = join(root, `${process.pid}-${randomUUID()}`)
  mkdirSync(directory)
  app.setPath('sessionData', directory)
  return () => {
    try { rmSync(directory, { recursive: true, force: true }) } catch { /* Chromium may release files only after exit. */ }
  }
}

export async function launchWindowProcess(options: { managerOnly?: boolean; instance?: InstanceConfig; tile?: boolean } = {}) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.SPARK_AUTO_PACK
  delete env.SPARK_DRAFT_PIPE
  delete env.SPARK_MANAGER_ONLY
  delete env.SPARK_INSTANCE_CONFIG
  delete env.SPARK_TILE_INSTANCE
  if (options.tile) env.SPARK_TILE_INSTANCE = '1'
  if (options.managerOnly) env.SPARK_MANAGER_ONLY = '1'
  if (options.instance) {
    env.SPARK_INSTANCE_CONFIG = JSON.stringify(options.instance)
    if (options.instance.packId) env.SPARK_AUTO_PACK = options.instance.packId
  }
  const debug = app.commandLine.hasSwitch('remote-debugging-port') ? ['--remote-debugging-port=0'] : []
  let args = [...(app.isPackaged ? [] : [app.getAppPath()]), ...debug]
  // Source launches go through the same build cache as the desktop shortcut.
  const sourceLauncher = !app.isPackaged && !env.ELECTRON_RENDERER_URL
  if (sourceLauncher) {
    env.ELECTRON_RUN_AS_NODE = '1'
    env.SPARK_ELECTRON_EXECUTABLE = process.execPath
    args = [join(app.getAppPath(), 'scripts/launch.mjs'), '--silent', ...debug]
  }
  const monitor = sourceLauncher ? undefined : await createStartupMonitor()
  Object.assign(env, monitor?.env)
  const child = spawn(process.execPath, args, {
    cwd: app.isPackaged ? dirname(process.execPath) : app.getAppPath(),
    // Hide only the Node build launcher, never the Electron GUI process.
    env, detached: true, stdio: 'ignore', windowsHide: sourceLauncher
  })
  try {
    if (sourceLauncher) await waitForLauncher(child)
    else {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      await monitor!.wait(child)
    }
    child.unref()
  } catch (error) {
    await stopFailedStartup(child)
    throw error
  } finally { await monitor?.dispose() }
}
