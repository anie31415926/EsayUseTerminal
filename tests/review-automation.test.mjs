import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

const out = await build({ entryPoints: ['electron/ReviewAutomation.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { ReviewAutomation, validRegistration } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)
const registration = () => ({ key: 'a'.repeat(64), requestId: '2090999', cl: '7522486', ticket: '859698', cwd: 'C:/workspace', mode: 'repair', exclusiveWorkspace: true })
const snapshot = () => ({ id: '2090999', cl: '7522486', description: '#859698 test [check --manual @*ouye]', autoSubmit: false, manualSubmit: true, status: 'VERIFYING', finalCl: '' })
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'spark-automation-'))
  let current = snapshot(); let armed = 0; let observed = 0; let failGate = false; let dispatchEnabled = false
  const state = { running: false, config: { requestIds: [], intervalSeconds: 60 } }
  const monitor = { status: () => globalThis.structuredClone(state), includeRequest: (id) => { state.config.requestIds.push(id) }, start: async () => { state.running = true } }
  const repair = { enabled: false }
  const repairs = { status: () => ({ ...repair }), arm: async () => { armed++; if (failGate) throw new Error('lock'); repair.enabled = true }, pause: () => { repair.enabled = false }, observe: async () => { observed++ } }
  const create = () => new ReviewAutomation(root, monitor, repairs, async () => 'not-a-token', () => {}, async () => current, () => !dispatchEnabled)
  try { await run({ root, create, monitor, repairs, state, set: (s) => { current = s }, setDispatch: () => { dispatchEnabled = true }, fail: () => { failGate = true }, counts: () => ({ armed, observed }) }) }
  finally { await rm(root, { recursive: true, force: true }) }
}
test('registration binds exact request, CL, ticket and exclusive repair authorization', async () => {
  assert.equal(validRegistration(registration()), true)
  for (const change of [{ key: 'x' }, { exclusiveWorkspace: false }, { mode: 'submit' }, { cl: '../1' }]) assert.equal(validRegistration({ ...registration(), ...change }), false)
})
test('successful submission binding starts monitor, arms once and duplicate connect is idempotent', () => fixture(async ({ create, counts, root }) => {
  const a = create(); const result = await a.register(registration())
  assert.equal(result.monitor.running, true); assert.equal(result.repair.enabled, true)
  assert.equal(result.entries[0].state, 'active'); assert.equal(counts().armed, 1)
  await a.register(registration()); assert.equal(counts().armed, 1)
  assert.ok(!(await readFile(join(root, 'review-monitor/automation.json'), 'utf8')).includes('not-a-token'))
}))
test('initializing queues safely and only a fresh eligible observation arms repair', () => fixture(async ({ create, set, counts }) => {
  set({ ...snapshot(), status: 'INITIALIZING' }); const a = create()
  assert.equal((await a.register(registration())).entries[0].state, 'waiting')
  assert.equal(counts().armed, 0)
  await a.observe(snapshot()); assert.equal(a.status().entries[0].state, 'active'); assert.equal(counts().armed, 1)
}))
test('explicit stop or restart cannot be undone by duplicate registration', () => fixture(async ({ create, repairs }) => {
  const a = create(); await a.register(registration()); a.pause(true); repairs.pause()
  assert.equal((await a.register(registration())).entries[0].state, 'paused'); assert.equal(a.status().repair.enabled, false)
  const b = create(); assert.equal((await b.register(registration())).entries[0].state, 'paused')
}))
test('a gate failure keeps monitoring but blocks repair without automatic retries', () => fixture(async ({ create, fail, counts }) => {
  fail(); const a = create(); const result = await a.register(registration())
  assert.equal(result.monitor.running, true); assert.equal(result.repair.enabled, false); assert.equal(result.entries[0].state, 'blocked')
  await a.observe(snapshot()); await a.register(registration()); assert.equal(counts().armed, 1)
}))
test('mismatched, completed, paused or changed-policy reviews never arm', () => fixture(async ({ create, set, counts }) => {
  for (const change of [{ cl: '1' }, { description: '#8596980 wrong' }, { manualSubmit: false }, { status: 'PAUSED' }, { status: 'COMPLETED', finalCl: '999' }]) {
    set({ ...snapshot(), ...change }); await assert.rejects(create().register(registration()))
  }
  assert.equal(counts().armed, 0)
}))
test('adding a request preserves an active listener and unrelated request/settings', () => fixture(async ({ create, state, counts }) => {
  state.running = true; state.config.requestIds = ['2088543']; const a = create()
  const result = await a.register(registration())
  assert.equal(result.entries[0].state, 'active'); assert.deepEqual(state.config.requestIds, ['2088543', '2090999']); assert.equal(state.running, true); assert.equal(state.config.intervalSeconds, 60); assert.equal(counts().armed, 1)
}))
test('monitor-only registration never grants write authority and an existing task cannot be replaced', () => fixture(async ({ create, counts }) => {
  const a = create(); const r = { ...registration(), mode: 'monitor', exclusiveWorkspace: false }
  await a.register(r); assert.equal(counts().armed, 0)
  await assert.rejects(a.register(registration()), /不同绑定/)
}))
test('a completed monitored request cannot pause an unrelated manually authorized repair', () => fixture(async ({ create, repairs }) => {
  const a = create(); await a.register({ ...registration(), mode: 'monitor', exclusiveWorkspace: false })
  const status = repairs.status
  repairs.status = () => ({ ...status(), enabled: true, authorization: { requestId: '999' } })
  let paused = false; repairs.pause = () => { paused = true }
  await a.observe({ ...snapshot(), status: 'COMPLETED', finalCl: '123' })
  assert.equal(paused, false); assert.equal(a.status().entries[0].state, 'active')
}))

test('platform submission policy permits repair before approval and read-only monitoring after final entry', () => fixture(async ({ create, set, counts }) => {
  set({ ...snapshot(), autoSubmit: true, manualSubmit: false, description: '#859698 test [check @ouye]' })
  const a = create(); await a.register({ ...registration(), autoSubmit: true })
  assert.equal(counts().armed, 1)
  a.pause()
  set({ ...snapshot(), id: '2090998', autoSubmit: true, manualSubmit: false, status: 'POSTING', finalCl: '999' })
  const monitor = create()
  const result = await monitor.register({ ...registration(), key: 'b'.repeat(64), requestId: '2090998', mode: 'monitor', autoSubmit: true })
  assert.equal(result.entries.find((e) => e.registration.requestId === '2090998').state, 'active')
  assert.equal(result.monitor.running, true); assert.equal(counts().armed, 1)
}))

test('CLI registration and delayed repair cannot bypass original-terminal mode exclusivity', () => fixture(async ({ create, set, setDispatch, counts }) => {
  const a = create(); set({ ...snapshot(), status: 'INITIALIZING' }); await a.register(registration())
  setDispatch(); await a.observe(snapshot())
  assert.equal(counts().armed, 0); assert.equal(a.status().entries[0].state, 'blocked')
  await assert.rejects(a.register({ ...registration(), key: 'b'.repeat(64) }), /双重派发/)
}))
