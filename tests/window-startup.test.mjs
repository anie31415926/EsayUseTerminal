import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, writeFile } from 'node:fs/promises'
import { createStartupMonitor } from '../scripts/window-startup.mjs'
import { waitForLauncher } from '../scripts/window-startup.mjs'
import { EventEmitter } from 'node:events'

test('startup requires a matching process/token and a ready receipt, not only spawn', async () => {
  const monitor = await createStartupMonitor(1000)
  try {
    const child = { pid: 123, exitCode: null, signalCode: null }
    const waiting = monitor.wait(child)
    let finished = false
    void waiting.then(() => { finished = true })
    await writeFile(monitor.env.SPARK_STARTUP_FILE, JSON.stringify({ pid: 124, token: monitor.env.SPARK_STARTUP_TOKEN, ready: true }))
    await new Promise(resolve => globalThis.setTimeout(resolve, 80))
    assert.equal(finished, false)
    await writeFile(monitor.env.SPARK_STARTUP_FILE, JSON.stringify({ pid: child.pid, token: monitor.env.SPARK_STARTUP_TOKEN, ready: true }))
    await waiting
  } finally { await monitor.dispose() }
  await assert.rejects(access(monitor.env.SPARK_STARTUP_FILE))
})

test('startup surfaces renderer errors and early process exits including a zero exit', async () => {
  for (const error of ['Renderer initialization failed', null]) {
    const monitor = await createStartupMonitor(1000)
    try {
      const child = { pid: 123, exitCode: error ? null : 0, signalCode: null }
      if (error) await writeFile(monitor.env.SPARK_STARTUP_FILE, JSON.stringify({ pid: child.pid, token: monitor.env.SPARK_STARTUP_TOKEN, error }))
      await assert.rejects(monitor.wait(child), error ? /Renderer initialization failed/ : /exited before its window was ready/)
    } finally { await monitor.dispose() }
  }
})

test('startup times out instead of accepting an invisible or stalled process', async () => {
  const monitor = await createStartupMonitor(20)
  try { await assert.rejects(monitor.wait({ pid: 123, exitCode: null, signalCode: null }), /did not confirm a visible, initialized window/) }
  finally { await monitor.dispose() }
})

test('source new-window requests wait for the launcher to confirm success and expose failures', async () => {
  for (const code of [0, 1]) {
    const child = new EventEmitter()
    const waiting = waitForLauncher(child, 1000)
    child.emit('exit', code, null)
    if (code === 0) await waiting
    else await assert.rejects(waiting, /new-window launcher failed/)
  }
  const child = new EventEmitter()
  await assert.rejects(waitForLauncher(child, 20), /new-window launcher timed out/)
})
