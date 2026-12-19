import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { setTimeout as delay } from 'node:timers/promises'

const out = await build({ entryPoints: ['electron/ReviewDispatch.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { ReviewDispatch, readDispatchThread, readDispatchTaskMarker, dispatchIdentity, dispatchPrompt } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)
const binding = () => ({ requestId: '2090381', cl: '7522486', ticket: '859698', cwd: 'C:/workspace', instanceId: '0dae935f-c358-4703-929e-0b1cd79fb37e', instanceStartedAt: 1234,
  sessionId: '2828839e-fe99-46fe-8ef2-e6a8668a284a', threadId: '01a1ed55-827b-7181-a37d-1472770eb56e', autoReshelve: true, enabled: true })
const snapshot = () => ({ id: '2090381', cl: '7522486', description: '#859698 test [check --manual @*ouye]', autoSubmit: false, manualSubmit: true, status: 'REVIEWING', finalCl: '', patchId: '1234567', ai: { status: 'completed', markdown: 'confirmed issue', verdict: 'FAILED', digest: 'a'.repeat(64) } })
const instance = () => ({ id: binding().instanceId, startedAt: 1234, cwd: 'C:/workspace', busy: false, preview: '#859698 completed\n› Ask Codex to do anything', sessions: [{ id: binding().sessionId, cwd: 'C:/workspace', exited: false }] })
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'spark-dispatch-')); let live = snapshot(); let target = instance(); let state = 'idle'; let marker = false; const sent = []; const controllers = []
  const peer = { list: async () => target ? [target] : [], dispatch: async (id, command) => { sent.push({ id, command }); return { ok: true } } }
  const create = () => { const c = new ReviewDispatch(root, peer, async () => 'private-test-token', async () => live, () => state, () => marker); controllers.push(c); return c }
  try { await run({ root, create, peer, sent, setLive: (s) => { live = s }, setTarget: (s) => { target = s }, setThread: (s) => { state = s }, setMarker: (s) => { marker = s } }) }
  finally { for (const c of controllers) c.pause(); await rm(root, { recursive: true, force: true }) }
}
async function ready(controller) { await controller.observe(snapshot()); await delay(1520); await controller.observe(snapshot()) }
test('dispatch identity rejects finished/paused requests, wrong tickets and policy drift', () => {
  dispatchIdentity(binding(), snapshot())
  for (const change of [{ cl: '1' }, { description: '#8596980 wrong' }, { manualSubmit: false }, { status: 'PAUSED' }, { status: 'COMPLETED', finalCl: '1' }]) assert.throws(() => dispatchIdentity(binding(), { ...snapshot(), ...change }))
})

test('platform automatic submission permits exact original-terminal repair and keeps final submit on the platform', () => {
  const b = { ...binding(), autoSubmit: true }
  const s = { ...snapshot(), autoSubmit: true, manualSubmit: false, description: '#859698 test [check @ouye]' }
  dispatchIdentity(b, s)
  assert.throws(() => dispatchIdentity(b, snapshot()))
  assert.throws(() => dispatchIdentity(b, { ...s, autoSubmit: undefined }))
  for (const status of ['SUBMITTABLE', 'SUBMITTING', 'POSTING', 'COMPLETED']) assert.throws(() => dispatchIdentity(b, { ...s, status }))
  const prompt = dispatchPrompt(b, s, { id: 'fixture', taskFile: 'task.json', resultFile: 'result.json' })
  assert.match(prompt, /canAutoSubmit 必须保持 true/)
  assert.match(prompt, /交给平台/)
  assert.match(prompt, /用户授权的 P4Lab 锁例外/)
  assert.match(prompt, /其他\/混合\/无法核实持有者一律停止/)
  assert.match(prompt, /未取得原 CL opened 的修改只能留本地/)
  assert.match(prompt, /直接完成最小修复、验证和归档/)
  assert.match(prompt, /非豁免文件锁/)
  assert.ok(!prompt.includes('canAutoSubmit=false'))
  assert.ok(!prompt.includes('保留官方 --manual'))
})

test('platform submission during final read cancels queued repair without injection', () => fixture(async ({ create, setLive, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await c.observe(snapshot()); await delay(1520)
  setLive({ ...snapshot(), status: 'SUBMITTING' }); await c.observe(snapshot())
  assert.equal(sent.length, 0); assert.equal(c.status().bindings[0].enabled, false)
}))
test('native exact-thread events distinguish busy/idle, wrong cwd and malformed evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'spark-thread-state-'))
  try {
    const thread = binding().threadId; const date = new Date(Number.parseInt(thread.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10).split('-')
    const dir = join(root, 'sessions', ...date); await mkdir(dir, { recursive: true }); const file = join(dir, `rollout-${thread}.jsonl`)
    const meta = JSON.stringify({ type: 'session_meta', payload: { id: thread, cwd: binding().cwd } })
    const event = (type) => JSON.stringify({ type: 'event_msg', payload: { type } })
    await writeFile(file, meta + '\n' + event('task_started') + '\n'); assert.equal(readDispatchThread(thread, binding().cwd, root), 'busy')
    await writeFile(file, meta + '\n' + event('task_complete') + '\n'); assert.equal(readDispatchThread(thread, binding().cwd, root), 'idle')
    assert.equal(readDispatchThread(thread, 'C:/other', root), 'unknown')
    await writeFile(file, meta + '\n' + event('task_complete')); assert.equal(readDispatchThread(thread, binding().cwd, root), 'unknown')
  } finally { await rm(root, { recursive: true, force: true }) }
})
test('long native turns retain busy evidence and complete UTF-8 records across tail windows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'spark-thread-long-'))
  try {
    const b = binding(); const day = new Date(Number.parseInt(b.threadId.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10).split('-')
    const dir = join(root, 'sessions', ...day); await mkdir(dir, { recursive: true })
    const file = join(dir, `rollout-${b.threadId}.jsonl`)
    const row = (type, payload) => JSON.stringify({ type, payload }) + '\n'
    const meta = row('session_meta', { id: b.threadId, cwd: b.cwd })
    const completed = row('event_msg', { type: 'task_complete', last_agent_message: '#859698 completed' })
    const output = row('response_item', { type: 'function_call_output', output: '费用查询'.repeat(400000) })
    await writeFile(file, meta + completed + row('event_msg', { type: 'task_started' }) + output)
    assert.equal(readDispatchThread(b.threadId, b.cwd, root), 'busy')
    assert.equal(readDispatchTaskMarker(b, root), false)
    await writeFile(file, meta + completed + output)
    assert.equal(readDispatchThread(b.threadId, b.cwd, root), 'idle')
    assert.equal(readDispatchTaskMarker(b, root), true)
    await writeFile(file, meta + completed + 'invalid\n' + output)
    assert.equal(readDispatchThread(b.threadId, b.cwd, root), 'unknown')
    await writeFile(file, meta + completed + output.slice(0, -1))
    assert.equal(readDispatchThread(b.threadId, b.cwd, root), 'unknown')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('exact original terminal receives one full prompt per patch; intent persisted first and no token in task', () => fixture(async ({ root, create, peer, sent }) => {
  const send = peer.dispatch; peer.dispatch = async (...args) => {
    const persisted = JSON.parse(await readFile(join(root, 'review-monitor/dispatch.json'), 'utf8')); assert.equal(persisted.jobs[0].state, 'sending')
    return send(...args)
  }
  const controller = create(); await controller.arm(binding(), ['2090381']); await ready(controller); await controller.observe(snapshot())
  assert.equal(sent.length, 1); assert.equal(sent[0].id, binding().instanceId); assert.equal(sent[0].command.sessionId, binding().sessionId)
  assert.equal(sent[0].command.pack.inputTransport, 'codex-editor'); assert.equal(sent[0].command.pack.launchCommand, undefined)
  assert.match(sent[0].command.pack.injectText, /CODEX_THREAD_ID/)
  assert.equal(controller.status().jobs[0].state, 'delivered')
  assert.ok(!(await readFile(controller.status().jobs[0].taskFile, 'utf8')).includes('private-test-token'))
  assert.equal(create().status().bindings[0].enabled, false)
}))
test('busy AI stays queued even though manager busy=false, and an explicit all-clear never dispatches', () => fixture(async ({ create, setThread, setLive, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381']); setThread('busy'); await ready(c)
  assert.equal(sent.length, 0); assert.equal(c.status().jobs[0].state, 'queued')
  setThread('idle'); const passed = { ...snapshot(), ai: { ...snapshot().ai, verdict: 'PASSED', markdown: 'No issues', digest: 'clear' } }; setLive(passed); await c.observe(passed)
  assert.equal(sent.length, 0)
}))

for (const verdict of ['IMPORTANT', 'WARN', 'NEW_VERDICT', '', 'PASSED']) {
  test(`completed ${verdict || 'empty'} verdict with findings reaches the original Agent once`, () => fixture(async ({ create, setLive, sent }) => {
    const s = { ...snapshot(), ai: { ...snapshot().ai, verdict, markdown: '### 审查问题\n[WARN] 生产接线未覆盖' } }
    setLive(s); const c = create(); await c.arm(binding(), [s.id])
    await c.observe(s); await delay(1520); await c.observe(s); await c.observe(s)
    assert.equal(sent.length, 1); assert.equal(c.status().jobs[0].state, 'delivered')
    assert.match(sent[0].command.pack.injectText, /先自行判断/)
  }))
}

test('empty, incomplete and explicitly clear reports do not enqueue work', () => fixture(async ({ create, setLive, sent }) => {
  setLive({ ...snapshot(), ai: { ...snapshot().ai, markdown: '' } })
  const c = create(); await c.arm(binding(), ['2090381'])
  for (const ai of [{ ...snapshot().ai, markdown: '' }, { ...snapshot().ai, status: 'running' },
    { ...snapshot().ai, verdict: 'PASSED', markdown: '未发现任何问题\n### 测试建议\n1. 核对地图显示' }]) {
    const s = { ...snapshot(), ai }; setLive(s); await c.observe(s)
  }
  assert.equal(sent.length, 0); assert.equal(c.status().jobs.length, 0)
}))
test('changed report, missing target and pause prevent sending; no retarget fallback', () => fixture(async ({ create, setTarget, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await c.observe(snapshot()); c.pause(); await delay(1520); await c.observe(snapshot()); assert.equal(sent.length, 0)
  const other = create(); await other.arm(binding(), ['2090381']); setTarget(null); await other.observe({ ...snapshot(), patchId: 'next' })
  assert.equal(sent.length, 0); assert.equal(other.status().bindings[0].enabled, false)
}))
test('unknown delivery or native-draft refusal cannot cause automatic resends', () => fixture(async ({ create, peer, sent }) => {
  peer.dispatch = async () => { sent.push({}); return { ok: false, message: 'draft occupied' } }
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c); await c.observe(snapshot())
  assert.equal(sent.length, 1); assert.equal(c.status().jobs[0].state, 'uncertain'); assert.equal(c.status().bindings[0].enabled, false)
  await assert.rejects(c.arm(binding(), ['2090381']), /未知/)
}))
test('only matching execution receipts close delivery and never claim remote approval', () => fixture(async ({ create }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c); const job = c.status().jobs[0]
  await writeFile(job.resultFile, JSON.stringify({ jobId: 'wrong', threadId: binding().threadId, status: 'repaired', summary: 'fake' })); assert.equal(c.status().jobs[0].state, 'delivered')
  await writeFile(job.resultFile, JSON.stringify({ jobId: job.id, threadId: binding().threadId, status: 'blocked', summary: 'lock' })); assert.equal(c.status().jobs[0].state, 'reported'); assert.equal(c.status().bindings[0].enabled, false)
}))

test('explicit blocked recovery preserves receipts, uses same target and requeues once with a new durable job', () => fixture(async ({ create, root, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c)
  const original = c.status().jobs[0]
  const receipt = JSON.stringify({ jobId: original.id, threadId: binding().threadId, status: 'blocked', summary: 'P4Lab lock' })
  await writeFile(original.resultFile, receipt)
  assert.equal(c.status().bindings[0].enabled, false)
  const reopened = create(); await reopened.retryBlocked(original.id, ['2090381'])
  await reopened.retryBlocked(original.id, ['2090381'])
  assert.equal(reopened.status().jobs.length, 2)
  const retry = reopened.status().jobs[1]
  assert.equal(retry.retryOf, original.id); assert.equal(retry.state, 'queued')
  assert.notEqual(retry.id, original.id); assert.notEqual(retry.resultFile, original.resultFile)
  assert.equal(await readFile(original.resultFile, 'utf8'), receipt)
  const saved = JSON.parse(await readFile(join(root, 'review-monitor/dispatch.json'), 'utf8'))
  assert.equal(saved.jobs[1].retryOf, original.id)
  await ready(reopened); assert.equal(sent.length, 2)
  assert.equal(reopened.status().jobs[1].state, 'delivered')
  await reopened.observe(snapshot()); assert.equal(sent.length, 2)
}))

test('blocked recovery refuses stale reports, busy threads, wrong receipts and successful/unknown deliveries', () => fixture(async ({ create, setLive, setThread }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c)
  const j = c.status().jobs[0]
  await assert.rejects(c.retryBlocked(j.id, ['2090381']), /blocked|未收口/)
  const record = (status, threadId = binding().threadId) => writeFile(j.resultFile, JSON.stringify({ jobId: j.id, threadId, status, summary: 'fixture' }))
  await record('blocked', 'wrong'); await assert.rejects(c.retryBlocked(j.id, ['2090381']), /blocked|回执/)
  await record('blocked'); setThread('busy'); await assert.rejects(c.retryBlocked(j.id, ['2090381']), /空闲/)
  setThread('idle'); setLive({ ...snapshot(), patchId: 'changed' }); await assert.rejects(c.retryBlocked(j.id, ['2090381']), /轮次/)
  assert.equal(c.status().jobs.length, 1)
}))

test('a successful execution cannot be converted into a blocked retry by changing its receipt', () => fixture(async ({ create }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c)
  const j = c.status().jobs[0]
  const write = (status) => writeFile(j.resultFile, JSON.stringify({ jobId: j.id, threadId: binding().threadId, status, summary: 'fixture' }))
  await write('no_action'); c.status(); await write('blocked')
  await assert.rejects(c.retryBlocked(j.id, ['2090381']), /并非 blocked/)
  assert.equal(c.status().jobs.length, 1)
}))

test('only a verified explicit blocked retry may recover after its ticket scrolls out of the preview', () => fixture(async ({ create, setTarget, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c)
  const original = c.status().jobs[0]
  const receipt = JSON.stringify({ jobId: original.id, threadId: binding().threadId, status: 'blocked', summary: 'tool lock' })
  await writeFile(original.resultFile, receipt); c.status()
  setTarget({ ...instance(), preview: 'result.json 已写入。\n› Ask Codex to do anything' })
  const reopened = create(); await reopened.retryBlocked(original.id, ['2090381'])
  await writeFile(original.resultFile, JSON.stringify({ jobId: original.id, threadId: 'other-thread', status: 'blocked' }))
  await ready(reopened); assert.equal(sent.length, 1)
  await writeFile(original.resultFile, receipt)
  await ready(reopened); assert.equal(sent.length, 2)
  assert.equal(sent[1].id, binding().instanceId); assert.equal(sent[1].command.sessionId, binding().sessionId)
  assert.equal(reopened.status().jobs[1].state, 'delivered')
}))

test('ordinary dispatch still requires a task marker and blocked recovery rejects a different original binding', () => fixture(async ({ create, setTarget, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381'])
  setTarget({ ...instance(), preview: 'unrelated completed turn\n› Ask Codex to do anything' })
  await ready(c); assert.equal(sent.length, 0)
  setTarget(instance()); await ready(c)
  const original = c.status().jobs[0]
  await writeFile(original.resultFile, JSON.stringify({ jobId: original.id, threadId: binding().threadId, status: 'blocked', summary: 'tool lock' }))
  c.status()
  const task = JSON.parse(await readFile(original.taskFile, 'utf8')); task.binding.sessionId = 'another-session'
  await writeFile(original.taskFile, JSON.stringify(task))
  await assert.rejects(c.retryBlocked(original.id, ['2090381']), /绑定身份不符/)
  assert.equal(c.status().jobs.length, 1)
}))

test('live report drift and pause during final read prevent injection', () => fixture(async ({ create, setLive, peer, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381']); await c.observe(snapshot())
  setLive({ ...snapshot(), patchId: 'new-patch' }); await delay(1520); await c.observe(snapshot())
  assert.equal(sent.length, 0); assert.equal(c.status().jobs[0].state, 'stale')
  c.pause()
  const d = create(); setLive(snapshot()); await d.arm(binding(), ['2090381'])
  const next = { ...snapshot(), patchId: 'next-patch' }; setLive(next); await d.observe(next)
  const list = peer.list; peer.list = async () => { d.pause(); return list() }
  await delay(1520); await d.observe(next); assert.equal(sent.length, 0)
}))

test('arming catches up completed reports and dispatches automatically after stability, without another poll', () => fixture(async ({ create, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381'])
  assert.equal(c.status().jobs[0].state, 'queued')
  await delay(1750)
  assert.equal(sent.length, 1); assert.equal(c.status().jobs[0].state, 'delivered')
}))

test('scrolled task markers use exact native completion evidence, not an arbitrary idle terminal', () => fixture(async ({ create, setTarget, setMarker, setThread, sent }) => {
  setTarget({ ...instance(), preview: '› Ask Codex to do anything' })
  const c = create(); await c.arm(binding(), ['2090381']); await ready(c)
  assert.equal(sent.length, 0)
  setMarker(true); setThread('busy'); await ready(c); assert.equal(sent.length, 0)
  setThread('idle'); await ready(c); assert.equal(sent.length, 1)
}))

test('native marker fallback reads only the latest completed turn with exact thread/cwd and ticket boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'spark-task-marker-'))
  try {
    const b = binding(); const date = new Date(Number.parseInt(b.threadId.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10).split('-')
    const dir = join(root, 'sessions', ...date); await mkdir(dir, { recursive: true }); const file = join(dir, `rollout-${b.threadId}.jsonl`)
    const meta = JSON.stringify({ type: 'session_meta', payload: { id: b.threadId, cwd: b.cwd } }) + '\n'
    const event = (type, last_agent_message) => JSON.stringify({ type: 'event_msg', payload: { type, last_agent_message } }) + '\n'
    const complete = event('task_complete', '#859698 / CL7522486 ready')
    await writeFile(file, meta + complete); assert.equal(readDispatchTaskMarker(b, root), true)
    assert.equal(readDispatchTaskMarker({ ...b, cwd: 'C:/other' }, root), false)
    for (const suffix of [event('task_started'), event('turn_aborted'), event('task_complete', 'unrelated task'), event('task_complete', '#8596980 CL75224860')]) {
      await writeFile(file, meta + complete + suffix); assert.equal(readDispatchTaskMarker(b, root), false)
    }
    await writeFile(file, meta + complete + JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call_output', output: '#859698' } }) + '\n')
    assert.equal(readDispatchTaskMarker(b, root), true)
    await writeFile(file, meta + event('task_complete', 'unrelated task') + JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call_output', output: '#859698' } }) + '\n')
    assert.equal(readDispatchTaskMarker(b, root), false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('activation provenance is additive and cannot change an existing terminal target', () => fixture(async ({ create, setThread }) => {
  setThread('busy')
  const c = create(); await c.arm(binding(), ['2090381'])
  const activation = { source: 'manager', at: new Date().toISOString() }
  await c.arm({ ...binding(), activation }, ['2090381'])
  assert.deepEqual(c.status().bindings[0].activation, activation)
  await assert.rejects(c.arm({ ...binding(), activation, sessionId: '11111111-2222-4333-8444-555555555555' }, ['2090381']), /不同目标/)
}))

test('restart never resumes unsent work until explicit arm, and in-flight sending becomes uncertain', () => fixture(async ({ create, root, setThread, sent }) => {
  setThread('busy')
  const c = create(); await c.arm(binding(), ['2090381'])
  const reopened = create()
  assert.equal(reopened.status().jobs[0].state, 'paused')
  setThread('idle'); await ready(reopened); assert.equal(sent.length, 0)
  await reopened.arm(binding(), ['2090381']); await ready(reopened); assert.equal(sent.length, 1)
  reopened.pause()
  const file = join(root, 'review-monitor/dispatch.json')
  const saved = JSON.parse(await readFile(file, 'utf8')); saved.jobs[0].state = 'sending'
  await writeFile(file, JSON.stringify(saved))
  const crashed = create()
  assert.equal(crashed.status().jobs[0].state, 'uncertain')
  await assert.rejects(crashed.arm(binding(), ['2090381']), /未知/)
  assert.equal(sent.length, 1)
}))

test('unknown native thread evidence blocks instead of remaining silently queued', () => fixture(async ({ create, setThread, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381'])
  setThread('unknown'); await c.observe(snapshot())
  assert.equal(c.status().jobs[0].state, 'blocked')
  assert.equal(c.status().bindings[0].enabled, false)
  await delay(1750); assert.equal(sent.length, 0)
}))

test('a changed same-patch report replaces only unsent work and the stability callback reads the latest digest', () => fixture(async ({ create, setLive, sent }) => {
  const c = create(); await c.arm(binding(), ['2090381'])
  const updated = { ...snapshot(), ai: { ...snapshot().ai, digest: 'b'.repeat(64), markdown: 'updated confirmed issue' } }
  setLive(updated)
  await delay(1750)
  assert.equal(sent.length, 1)
  const jobs = c.status().jobs
  assert.equal(jobs[0].state, 'stale'); assert.equal(jobs[1].digest, updated.ai.digest)
  assert.equal(jobs[1].state, 'delivered')
  const changedAgain = { ...updated, ai: { ...updated.ai, digest: 'c'.repeat(64) } }
  setLive(changedAgain); await c.observe(changedAgain)
  assert.equal(sent.length, 1, 'an already sent patch is never resent for a changed body')
}))
