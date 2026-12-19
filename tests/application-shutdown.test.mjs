import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['electron/ApplicationShutdown.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { ApplicationShutdown } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

test('last-window and explicit quit share a single cleanup and permit quit only after drain', async () => {
  let complete
  let cleanups = 0
  let quits = 0
  let exits = 0
  const shutdown = new ApplicationShutdown({
    cleanup: () => { cleanups++; return new Promise((resolve) => { complete = resolve }) },
    quit: () => { quits++ }, exit: () => { exits++ }, report: () => {}
  }, 100, 100)
  shutdown.request(); shutdown.request()
  await delay(5)
  assert.equal(cleanups, 1)
  assert.ok(shutdown.started && !shutdown.readyToQuit && !quits)
  complete()
  await delay(5)
  assert.ok(shutdown.readyToQuit && quits === 1 && exits === 0)
  shutdown.finished()
})

test('stalled cleanup is bounded and cannot later restart quit', async () => {
  let complete
  const events = []
  const shutdown = new ApplicationShutdown({
    cleanup: () => new Promise((resolve) => { complete = resolve }),
    quit: () => events.push('quit'), exit: () => events.push('exit'), report: () => {}
  }, 20, 20)
  shutdown.request()
  await delay(50)
  assert.deepEqual(events, ['exit'])
  complete()
  await delay(5)
  assert.deepEqual(events, ['exit'])
})

test('Electron quit stall and synchronous cleanup failure both reach the exit fallback', async () => {
  for (const fail of [false, true]) {
    const events = []
    const shutdown = new ApplicationShutdown({
      cleanup: () => { if (fail) throw new Error('cleanup failed'); return Promise.resolve() },
      quit: () => events.push('quit'), exit: () => events.push('exit'), report: () => {}
    }, 20, 20)
    shutdown.request()
    await delay(50)
    assert.deepEqual(events, fail ? ['exit'] : ['quit', 'exit'])
  }
})
