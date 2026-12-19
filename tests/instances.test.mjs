import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

async function bundle(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm' })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}
const { InstancePeer } = await bundle('electron/InstancePeer.ts')
const { validInstanceCommand, validInstanceConfig, validInstanceReport, validPack, instanceColor, instanceLabel, nextInstanceColor } = await bundle('src/shared/instances.ts')
const { nextInstanceBounds, clientSlots } = await bundle('electron/instanceLayout.ts')

test('workspace reserves its toolbar, supports single displays and rejects out-of-page commands', () => {
  const display = { id: 1, workArea: { x: 0, y: 30, width: 1920, height: 1044 } }
  const slots = clientSlots(display.workArea, display.workArea, display.workArea)
  assert.equal(slots.length, 6)
  assert.deepEqual(slots[0], { x: 640, y: 44, width: 640, height: 500 })
  assert.deepEqual(slots[5], { x: 1280, y: 544, width: 640, height: 500 })
  for (const side of [-1, 1]) {
    const secondary = { id: 2, workArea: { ...display.workArea, x: side * 1920 } }
    const layout = clientSlots(secondary.workArea, display.workArea, { width: 2880, height: 1566 })
    assert.equal(layout[0].y, 66)
    assert.deepEqual(layout.map(s => s.x), side < 0
      ? [1920, 1920, 960, 960, 0, 0]
      : [0, 0, 960, 960, 1920, 1920])
  }
  const command = { type: 'dock', owner: 1, host: 2, bounds: slots[0] }
  assert.ok(validInstanceCommand(command))
  for (const x of [-1, 0.5, 65536, '1']) assert.equal(validInstanceCommand({ ...command, bounds: { ...slots[0], x } }), false)
})

test('manager starts near the primary, reuses holes and centers single screens', () => {
  const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const secondary = { id: 2, workArea: { x: -1536, y: 40, width: 1536, height: 800 } }
  assert.equal(nextInstanceBounds([primary], 1, []).x, 640)
  const running = []
  const next = () => nextInstanceBounds([primary, secondary], 1, running)
  for (const x of [-512, -1024, -1536]) {
    for (const y of [40, 440]) {
      const windowBounds = next()
      assert.deepEqual(windowBounds, { x, y, width: 512, height: 400 })
      running.push({ windowBounds })
    }
  }
  assert.deepEqual(next(), { x: 640, y: 0, width: 640, height: 520 })
  const [closed] = running.splice(2, 1)
  assert.deepEqual(next(), closed.windowBounds)
})

test('rightmost portrait secondary uses two columns and three rows without rounding gaps', () => {
  const displays = [0, 1, 2].map(id => ({ id, workArea: { x: id * 1001, y: -50, width: 1001, height: 1601 } }))
  const running = []
  for (const [y, height] of [[-50, 533], [483, 534], [1017, 534]]) {
    const windowBounds = nextInstanceBounds(displays, 0, running)
    assert.deepEqual(windowBounds, { x: 2002, y, width: 500, height })
    running.push({ windowBounds })
  }
  assert.equal(nextInstanceBounds(displays, 0, running).x, 2502)
})
const { runBatch } = await bundle('src/manager/BatchRunner.ts')
const { parseLibrary, libraryPacks, defaultLaunchSettings, expandLaunchDefaults, directoryKey } = await bundle('src/presets/library.ts')

function snapshot(id, name = '终端 中文') {
  return { id, pid: process.pid, name, group: '开发', cwd: 'C:\\work', startedAt: 1, activeSessionId: 'session-one', sessions: [{ id: 'session-one', title: 'PowerShell', shell: 'pwsh.exe', exited: false }], preview: 'PS C:\\work> ', busy: false, progress: '' }
}
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'spark-instances-'))
  const peers = []
  const create = async (manager = false, command = async () => ({ ok: true, message: 'done' })) => {
    let peer
    peer = new InstancePeer(root, manager, () => snapshot(peer.id), command)
    peers.push(peer); await peer.start(); return peer
  }
  try { await run(create, root) }
  finally { await Promise.all(peers.map((p) => p.stop())); await rm(root, { recursive: true, force: true }) }
}

test('window identity is independent of duplicate names and the locate flag is validated', () => {
  const id = '0378a7c6-8e75-4a51-9c34-f1442c3e6809'
  assert.equal(instanceColor(id), instanceColor(id))
  assert.match(instanceColor(id), /^hsl\(\d{1,3} 65% 65%\)$/)
  const colors = []
  for (let index = 0; index < 12; index++) colors.push(nextInstanceColor(colors))
  assert.equal(new Set(colors).size, 12, 'a sequential batch reuses a live window color')
  assert.equal(instanceColor(id, colors[1]), colors[1])
  assert.equal(nextInstanceColor(colors.slice(1)), colors[0], 'an unused color was not recycled')
  assert.match(nextInstanceColor(colors), /^#[a-f0-9]{6}$/)
  assert.equal(instanceLabel(71516), '窗口 #71516')
  assert.notEqual(instanceLabel(71516), instanceLabel(39820))
  assert.ok(validInstanceCommand({ type: 'focus', sessionId: 'exact-tab', identify: true }))
  assert.ok(validInstanceCommand({ type: 'focus' }), 'existing focus commands must remain compatible')
  assert.ok(!validInstanceCommand({ type: 'focus', identify: 'true' }))
})

test('independent peers discover live instances but exclude manager processes', () => fixture(async (create) => {
  const one = await create()
  const two = await create()
  const manager = await create(true)
  assert.deepEqual(new Set((await manager.list()).map((s) => s.id)), new Set([one.id, two.id]))
  await one.stop()
  assert.deepEqual((await manager.list()).map((s) => s.id), [two.id])
  assert.equal((await two.list())[0].name, '终端 中文')
}))

test('commands preserve Unicode and exact session targets across peer endpoints', () => fixture(async (create) => {
  const calls = []
  const one = await create(false, async (command) => { calls.push(command); return { ok: true, message: '已收到' } })
  const two = await create()
  const command = { type: 'send', sessionId: 'pinned-original-session', text: '中文\n完整内容 "quoted" 😀', submit: false }
  assert.deepEqual(await two.dispatch(one.id, command), { ok: true, message: '已收到' })
  assert.deepEqual(calls, [command])
  await assert.rejects(two.dispatch(one.id, { type: 'send', sessionId: '', text: 'x', submit: true }), /无效/)
  await assert.rejects(two.dispatch('../escape', { type: 'close' }), /无效/)
}))

test('stopped peers fail explicitly and another peer continues to work', () => fixture(async (create) => {
  const one = await create()
  const two = await create()
  const manager = await create(true)
  await one.stop()
  await assert.rejects(manager.dispatch(one.id, { type: 'close' }), /离线/)
  assert.deepEqual(await manager.dispatch(two.id, { type: 'focus' }), { ok: true, message: 'done' })
}))

test('registry skips corrupt files and cleans dead process manifests', () => fixture(async (create, root) => {
  const manager = await create(true)
  const directory = join(root, 'instance-registry')
  const dead = randomUUID()
  await writeFile(join(directory, `${dead}.json`), JSON.stringify({ id: dead, pid: 2147483647, token: randomUUID(), manager: false }))
  await writeFile(join(directory, `${randomUUID()}.json`), '{broken')
  assert.deepEqual(await manager.list(), [])
  assert.ok(!(await readdir(directory)).includes(`${dead}.json`))
}))

test('peer authentication rejects wrong tokens before performing actions', () => fixture(async (create) => {
  let calls = 0
  const peer = await create(false, async () => { calls++; return { ok: true, message: '' } })
  const endpoint = process.platform === 'win32' ? String.raw`\\.\pipe\spark-terminal-${peer.id}` : join(tmpdir(), `spark-terminal-${peer.id}.sock`)
  const response = await new Promise((resolve, reject) => {
    const socket = createConnection(endpoint); let buffer = ''
    socket.setEncoding('utf8'); socket.on('error', reject)
    socket.on('connect', () => socket.write(JSON.stringify({ token: randomUUID(), type: 'command', command: { type: 'close' } }) + '\n'))
    socket.on('data', (data) => { buffer += data })
    socket.on('end', () => resolve(JSON.parse(buffer)))
  })
  assert.equal(response.ok, false); assert.equal(calls, 0)
}))

test('manager activation reuses an existing live manager endpoint', () => fixture(async (create) => {
  const calls = []
  const peer = await create()
  assert.equal(await peer.focusManager(), false)
  await create(true, async (command) => { calls.push(command); return { ok: true, message: '' } })
  assert.equal(await peer.focusManager(), true)
  assert.deepEqual(calls, [{ type: 'focus' }])
}))

test('command validation bounds payloads and rejects control characters or invalid packs', () => {
  const send = { type: 'send', sessionId: 'one', text: 'hello\n中文\tOK', submit: true }
  assert.equal(validInstanceCommand(send), true)
  for (const text of [' ', '\x1b[31m', '\x03', 'x'.repeat(200001)]) assert.equal(validInstanceCommand({ ...send, text }), false)
  assert.equal(validPack({ id: 'x', name: 'x', readyTimeoutMs: Infinity }), false)
  assert.equal(validPack({ id: 'x', name: 'x', inputReadyPattern: '[' }), false)
  assert.equal(validPack({ id: 'x', name: 'x', launchCommand: 'one\ntwo' }), false)
  assert.equal(validInstanceConfig({ name: 'x', group: '', cwd: '' }), true)
  assert.equal(validInstanceReport({ ...snapshot('id'), sessions: [{ id: 'x' }] }), false)
  assert.equal(validInstanceReport({ ...snapshot('id'), initialization: { state: 'success', packName: '初始化', message: '完成' } }), true)
  assert.equal(validInstanceReport({ ...snapshot('id'), initialization: { state: 'other', packName: '初始化', message: '完成' } }), false)
})

test('shared content library preserves custom startup settings and excludes damaged or duplicate packs', () => {
  const pack = { id: 'custom-1', name: '项目初始化', injectText: '中文\n😀'.repeat(10000), launchCommand: 'codex --no-alt-screen', inputReadyPattern: '^›$', inputTransport: 'codex-editor', autoSubmit: true }
  const template = { name: '开发', rows: [{ name: 'one', group: '', cwd: '', packId: pack.id }] }
  const library = JSON.stringify({ packs: [pack, { ...pack, name: 'duplicate' }, { ...pack, id: 'codex-a1-full-access' }, { ...pack, id: 'bad', injectText: '\x1b[31m' }], templates: [template] })
  const empty = { packs: [], templates: [], directories: [], defaults: defaultLaunchSettings() }
  assert.deepEqual(parseLibrary(library), { ...empty, packs: [pack], templates: [template] })
  assert.ok(libraryPacks(library).some((p) => p.id === pack.id && p.injectText === pack.injectText))
  assert.deepEqual(parseLibrary('{broken'), empty)
  assert.deepEqual(parseLibrary('null'), empty)
})

test('manager settings preserve Unicode favorites and expand one default config into independent launch rows', () => {
  const directory = { id: 'one', name: '项目 中文', path: "C:\\work\\中文's project" }
  const defaults = { count: 4, namePrefix: '开发', cwd: directory.path, group: '同一项目', packId: 'custom-initialization' }
  const parsed = parseLibrary(JSON.stringify({ directories: [directory], defaults }))
  assert.deepEqual(parsed.directories, [directory]); assert.deepEqual(parsed.defaults, defaults)
  const rows = expandLaunchDefaults(parsed.defaults)
  assert.deepEqual(rows.map((row) => row.name), ['开发 1', '开发 2', '开发 3', '开发 4'])
  assert.ok(rows.every((row) => row.cwd === directory.path && row.group === defaults.group && row.packId === defaults.packId && validInstanceConfig(row)))
  rows[0].cwd = 'changed'
  assert.equal(rows[1].cwd, directory.path); assert.equal(parsed.defaults.cwd, directory.path)
  for (const count of [0, 13, 1.5, null, '3']) {
    assert.deepEqual(parseLibrary(JSON.stringify({ defaults: { ...defaults, count } })).defaults, defaultLaunchSettings())
    assert.throws(() => expandLaunchDefaults({ ...defaults, count }), /默认配置无效/)
  }
})

test('manager settings discard corrupt favorites and Windows path duplicates without damaging existing launch data', () => {
  assert.equal(directoryKey('C:/'), directoryKey('c:\\'))
  assert.notEqual(directoryKey('C:'), directoryKey('C:\\'))
  const directory = { id: 'one', name: 'repo', path: 'C:\\Work\\Repo' }
  const directories = [directory, { ...directory, id: 'case', path: 'c:/work/repo/' }, { ...directory, path: 'C:\\Other' }, { ...directory, id: 'empty', path: ' ' }, { ...directory, id: 'controls', path: 'C:\\bad\npath' }, { ...directory, id: 'non-string', name: 4 }]
  const template = { name: '旧启动组合', rows: [{ name: 'old', cwd: 'C:\\Other', group: '' }] }
  const result = parseLibrary(JSON.stringify({ directories, templates: [template], defaults: { count: 2 } }))
  assert.deepEqual(result.directories, [directory]); assert.deepEqual(result.templates, [template]); assert.deepEqual(result.defaults, defaultLaunchSettings())
  assert.equal(parseLibrary(JSON.stringify({ directories: Array.from({ length: 60 }, (_, i) => ({ id: String(i), name: String(i), path: `C:\\repo${i}` })) })).directories.length, 50)
})

test('batch worker bounds concurrency and isolates per-target failures', async () => {
  let active = 0; let maximum = 0
  const outcomes = new Map()
  await runBatch(Array.from({ length: 9 }, (_, i) => ({ id: String(i), value: i })), async (value) => {
    active++; maximum = Math.max(maximum, active)
    try { await delay(5); if (value === 3) throw new Error('offline'); return { ok: value !== 5, message: `result ${value}` } }
    finally { active-- }
  }, new globalThis.AbortController().signal, (id, value) => outcomes.set(id, value), 3)
  assert.equal(maximum, 3)
  assert.equal(outcomes.get('3').state, 'failed'); assert.equal(outcomes.get('5').state, 'failed')
  assert.equal([...outcomes.values()].filter((s) => s.state === 'success').length, 7)
})

test('cancelling a batch never dispatches queued work or automatically repeats sent work', async () => {
  const abort = new globalThis.AbortController(); const calls = []; const outcomes = new Map()
  await runBatch(Array.from({ length: 5 }, (_, i) => ({ id: String(i), value: i })), async (value) => {
    calls.push(value); abort.abort(); return { ok: true, message: 'sent' }
  }, abort.signal, (id, value) => outcomes.set(id, value), 1)
  assert.deepEqual(calls, [0]); assert.equal(outcomes.get('0').state, 'success')
  assert.equal([...outcomes.values()].filter((s) => s.state === 'cancelled').length, 4)
})

test('uncertain delivery is not classified as a retryable failure', async () => {
  const outcomes = new Map()
  await runBatch([{ id: 'one', value: 1 }], async () => ({ ok: false, message: 'acknowledgement lost', uncertain: true }), new globalThis.AbortController().signal, (id, result) => outcomes.set(id, result))
  assert.equal(outcomes.get('one').state, 'unknown')
})
