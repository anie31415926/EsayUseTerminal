import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['electron/Preferences.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { Preferences } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

test('independent stores see atomic changes and reject arbitrary paths and oversized values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-preferences-'))
  try {
    const one = new Preferences(directory)
    const two = new Preferences(directory)
    one.setItem('spark.theme', 'neon')
    two.setItem('spark.fontSize', '18')
    assert.equal(two.getItem('spark.theme'), 'neon')
    assert.equal(one.getItem('spark.fontSize'), '18')
    two.setItem('spark.theme', null)
    assert.equal(one.getItem('spark.theme'), null)
    assert.throws(() => one.getItem('../outside'))
    assert.throws(() => one.setItem('spark.cwd', 'x'.repeat(32769)))
    one.setItem('spark.manager', JSON.stringify({ packs: [{ id: 'long', name: '长内容', injectText: '中文\n'.repeat(20000) }] }))
    assert.equal(JSON.parse(two.getItem('spark.manager')).packs[0].injectText.length, 60000)
    assert.throws(() => one.setItem('spark.manager', 'x'.repeat(2000001)))
    await writeFile(join(one.directory, 'spark.zoom.json'), '{corrupt')
    assert.equal(one.getItem('spark.zoom'), null)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('legacy import runs once under concurrent startup and preserves newer values and deletions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-preferences-'))
  try {
    const one = new Preferences(directory)
    const two = new Preferences(directory)
    one.setItem('spark.fontSize', '20')
    one.setItem('spark.cwd', null)
    let imports = 0
    const read = async () => { imports++; await delay(30); return { 'spark.theme': 'neon', 'spark.fontSize': '12', 'spark.cwd': 'old' } }
    await Promise.all([one.importLegacy(read), two.importLegacy(read)])
    assert.equal(imports, 1)
    assert.equal(two.getItem('spark.theme'), 'neon')
    assert.equal(two.getItem('spark.fontSize'), '20')
    assert.equal(two.getItem('spark.cwd'), null)
    await one.importLegacy(() => { throw new Error('Must not reimport') })
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('failed legacy import releases its lock and can be retried', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-preferences-'))
  try {
    const store = new Preferences(directory)
    await assert.rejects(store.importLegacy(async () => { throw new Error('Reader failed') }))
    await store.importLegacy(async () => ({ 'spark.zoom': '1.1' }))
    assert.equal(store.getItem('spark.zoom'), '1.1')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('legacy import recovers an abandoned lock with no owner PID', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-preferences-'))
  try {
    const store = new Preferences(directory)
    const lock = join(store.directory, 'legacy-import.lock')
    await writeFile(lock, '')
    const stale = new Date(Date.now() - 20000)
    await utimes(lock, stale, stale)
    await store.importLegacy(async () => ({ 'spark.zoom': '1.3' }))
    assert.equal(store.getItem('spark.zoom'), '1.3')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
