import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { setTimeout as delay } from 'node:timers/promises'
import { setImmediate } from 'node:timers'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['electron/ProcessTreeCleanup.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { ProcessTreeCleanup } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

test('cleanup drain waits for the terminal output channel exit, not only kill completion', async () => {
  const cleanup = new ProcessTreeCleanup()
  let listener = () => {}
  let disposed = false
  let killed = false
  cleanup.terminate({
    pid: 0,
    onExit: (callback) => { listener = callback; return { dispose: () => { disposed = true } } },
    kill: () => { killed = true }
  })
  let drained = false
  const drain = cleanup.drain().then(() => { drained = true })
  await delay(20)
  assert.ok(killed && !drained && !disposed)
  listener()
  await drain
  assert.ok(drained && disposed)
})

test('synchronous terminal exit during kill does not leave a pending cleanup', async () => {
  const cleanup = new ProcessTreeCleanup()
  let listener = () => {}
  let disposed = false
  cleanup.terminate({
    pid: 0,
    onExit: (callback) => { listener = callback; return { dispose: () => { disposed = true } } },
    kill: () => listener()
  })
  await cleanup.drain()
  assert.ok(disposed)
})

test('stale native listeners cannot prevent shell termination or strand drain', async () => {
  const cleanup = new ProcessTreeCleanup()
  let killed = false
  cleanup.terminate({ pid: 0, onExit: () => { throw new Error('disposed') }, kill: () => { killed = true } })
  await cleanup.drain()
  assert.ok(killed)
})

test('drain lets terminal close callbacks unwind before the native environment is disposed', async () => {
  const cleanup = new ProcessTreeCleanup()
  let listener = () => {}
  let finalized = false
  cleanup.terminate({
    pid: 0,
    onExit: (callback) => { listener = callback; return { dispose() {} } },
    kill: () => { listener(); setImmediate(() => { finalized = true }) }
  })
  await cleanup.drain()
  assert.ok(finalized)
})
