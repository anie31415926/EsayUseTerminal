import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'

const { structuredClone } = globalThis
async function bundle(path) {
  const result = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}
const { ReviewRepair } = await bundle('electron/ReviewRepair.ts')
const { requireRepairable, safePath, sha256, captureGate, hasBlockingP4Concurrency } = await bundle('electron/repairGate.ts')
const { runRepairTask } = await bundle('electron/reviewRepairWorker.ts')
const { validRepairAuthorization } = await bundle('src/shared/reviewMonitor.ts')
const authorization = (cwd) => ({ requestId: '12345', cwd, cl: '1234567', ticket: '858284', maxRounds: 3, autoReshelve: true, exclusiveWorkspace: true })
const snapshot = () => ({ id: '12345', cl: '1234567', owner: 'owner', client: 'workspace', finalCl: '', description: '#858284 test [check --manual @reviewer]', autoSubmit: false, manualSubmit: true, status: 'REVIEWING', stage: 'REVIEW', patchId: '1795004791624', round: 1, jobs: [], approvals: [], ai: { status: 'completed', verdict: 'FAILED', markdown: 'source-backed defect', digest: 'digest', stage: 'ai_completed', updatedAt: '', attention: false } })
const toolHolder = 'tools@ejj-kehuduan-nieteng_lock_for_p4lab_check_on_jn-edge-05_in_A1'
const toolLock = () => ({ otherOpen: '1', otherOpen0: toolHolder, otherAction0: 'edit', otherLock: '', otherLock0: toolHolder, otherLockGlobal0: toolHolder })
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'spark-repair-'))
  const cwd = join(root, 'workspace'); await mkdir(join(cwd, '.workflow'), { recursive: true })
  await writeFile(join(cwd, 'code.cs'), 'original')
  const gate = { user: 'owner', client: 'workspace', environment: 'env', shelfIdentity: 'identity', files: [{ path: 'code.cs', depot: '//A1/trunk/code.cs', action: 'edit', digest: 'md5', baseline: sha256('original') }] }
  try { await run(root, cwd, gate) }
  finally { await rm(root, { recursive: true, force: true }) }
}
test('authorization is bounded, scoped and requires an exclusive workspace acknowledgement', () => fixture(async (_root, cwd) => {
  assert.equal(validRepairAuthorization(authorization(cwd)), true)
  for (const change of [{ maxRounds: 4 }, { exclusiveWorkspace: false }, { ticket: '' }, { requestId: '../1' }]) assert.equal(validRepairAuthorization({ ...authorization(cwd), ...change }), false)
  for (const path of ['../outside.cs', 'code.cs@=12', 'x/.../file', 'C:/outside.cs']) {
    if (path.includes('...')) continue
    assert.throws(() => safePath(cwd, path))
  }
  assert.equal(safePath(cwd, 'code.cs'), join(cwd, 'code.cs'))
}))

test('only the exact authorized P4Lab holder is exempt for assessment/local writes, never upload', () => {
  const check = (row, user = 'ejj-kehuduan-nieteng', client = 'Project-A1-ejj-kehuduan-nieteng-trunk', allow = true) => hasBlockingP4Concurrency(row, user, client, allow)
  assert.equal(check(toolLock()), false)
  assert.equal(check({}), false)
  assert.equal(check(toolLock(), undefined, undefined, false), true)
  assert.equal(check(toolLock(), 'someone-else'), true)
  assert.equal(check(toolLock(), undefined, 'other-workspace'), true)
  for (const changed of [{ otherOpen1: 'human@client', otherOpen: '2' }, { otherLock1: 'human@client' },
    { otherLockGlobal0: 'human@client' }, { otherOpen0: toolHolder + '-other' }, { otherAction0: 'delete' },
    { otherOpen: '2' }, { ourLock: '' }]) assert.equal(check({ ...toolLock(), ...changed }), true)
  for (const row of [{ otherLock: '' }, { otherOpen: '1' }, { otherLockGlobal: '' }, { otherLock0: toolHolder }]) assert.equal(check(row), true)
  const missing = toolLock(); delete missing.otherLock0
  assert.equal(check(missing), true)
})

test('preflight allows exact tool occupancy but upload preflight still blocks it', () => fixture(async (_root, cwd) => {
  const a = authorization(cwd)
  const user = 'ejj-kehuduan-nieteng'; const client = 'Project-A1-ejj-kehuduan-nieteng-trunk'
  const s = { ...snapshot(), owner: user, client }
  let occupancy = toolLock()
  const run = async (_cwd, args) => {
    if (args[0] === 'environment') return { environment: { workspaceRoot: cwd, user, clientOwner: user, client, clientStream: '//A1/trunk' }, environmentSnapshot: 'env' }
    const row = args.includes('change') ? { Status: 'pending', User: user, Client: client, Description: s.description }
      : args.includes('describe') ? { depotFile0: '//A1/trunk/code.cs', action0: 'edit', digest0: createHash('md5').update('original').digest('hex') }
      : args.includes('fstat') ? { depotFile: '//A1/trunk/code.cs', headRev: '2', haveRev: '2', ...occupancy } : {}
    return { result: { records: args.includes('opened') ? [] : [row] } }
  }
  assert.equal((await captureGate(a, s, true, run)).files.length, 1)
  await assert.rejects(captureGate(a, s, false, run), /非豁免/)
  occupancy = { ...toolLock(), otherOpen1: 'human@client', otherOpen: '2' }
  await assert.rejects(captureGate(a, s, true, run), /非豁免/)
}))
test('finished, paused, submitting, stale identity, clear reports and policy drift are never repaired', () => fixture(async (_root, cwd) => {
  const a = authorization(cwd)
  requireRepairable(a, snapshot())
  for (const change of [{ status: 'COMPLETED', finalCl: '999' }, { status: 'SUBMITTING' }, { status: 'CANCELLED' }, { cl: '999' }, { description: '#11111' }, { manualSubmit: false }, { ai: { ...snapshot().ai, verdict: 'PASSED', markdown: 'No issues' } }, { ai: { ...snapshot().ai, status: 'queued' } }]) assert.throws(() => requireRepairable(a, { ...snapshot(), ...change }))
  for (const verdict of ['IMPORTANT', 'WARN', 'UNKNOWN', 'PASSED']) requireRepairable(a, { ...snapshot(), ai: { ...snapshot().ai, verdict } })
  requireRepairable({ ...a, autoSubmit: true }, { ...snapshot(), autoSubmit: true, manualSubmit: false })
  assert.throws(() => requireRepairable({ ...a, autoSubmit: true }, { ...snapshot(), autoSubmit: undefined }))
}))
test('real preflight reducer checks complete shelf, MD5, owner, manual mode, revisions and concurrent locks', () => fixture(async (_root, cwd) => {
  let conflict = {}; let description = snapshot().description
  const runner = async (_cwd, args) => {
    if (args[0] === 'environment') return { environment: { workspaceRoot: cwd, user: 'owner', clientOwner: 'owner', client: 'workspace', clientStream: '//A1/trunk' }, environmentSnapshot: 'env' }
    const row = args.includes('change') ? { Status: 'pending', User: 'owner', Client: 'workspace', Description: description }
      : args.includes('describe') ? { depotFile0: '//A1/trunk/code.cs', action0: 'edit', digest0: createHash('md5').update('original').digest('hex') }
      : args.includes('fstat') ? { depotFile: '//A1/trunk/code.cs', headRev: '2', haveRev: '2', change: '1234567', action: 'edit', ...conflict }
      : { depotFile: '//A1/trunk/code.cs' }
    return { result: { records: [row] } }
  }
  const gate = await captureGate(authorization(cwd), snapshot(), true, runner)
  assert.equal(gate.files[0].baseline, sha256('original')); assert.equal(gate.files.length, 1)
  for (const issue of [{ otherOpen: '1' }, { otherLock: '1' }, { unresolved: '1' }, { haveRev: '1' }, { change: '999' }]) { conflict = issue; await assert.rejects(captureGate(authorization(cwd), snapshot(), true, runner), /并行|漂移/) }
  conflict = {}; description = '#858284 test [check @reviewer]'
  await assert.rejects(captureGate(authorization(cwd), snapshot(), true, runner), /提审标记/)
  const platform = { ...snapshot(), autoSubmit: true, manualSubmit: false, description }
  assert.equal((await captureGate({ ...authorization(cwd), autoSubmit: true }, platform, true, runner)).files.length, 1)
  description = snapshot().description; await writeFile(join(cwd, 'code.cs'), 'concurrent edit')
  await assert.rejects(captureGate(authorization(cwd), snapshot(), true, runner), /本地/)
}))
test('one patch dispatches once, intent is durable before delivery, restart never re-arms', () => fixture(async (root, cwd, gate) => {
  let calls = 0
  const controller = new ReviewRepair(root, async () => 'secret', async (file) => {
    calls++; assert.equal(JSON.parse(await readFile(join(root, 'review-monitor/repairs.json'), 'utf8')).runs.length, 1)
    assert.equal(JSON.parse(await readFile(file, 'utf8')).snapshot.patchId, snapshot().patchId)
    return 'only-new-instance'
  }, async () => snapshot(), async () => gate)
  await controller.arm(authorization(cwd), ['12345'])
  await controller.observe(snapshot()); await controller.observe(snapshot())
  assert.equal(calls, 1); assert.equal(controller.status().runs[0].instanceId, 'only-new-instance')
  const reopened = new ReviewRepair(root, async () => 'secret', async () => { throw new Error('must not launch') })
  assert.equal(reopened.status().enabled, false); reopened.pause()
  assert.equal((await readFile(join(root, 'review-monitor/repairs.json'), 'utf8')).includes('"enabled":true'), true, 'unrelated stopped manager overwrote active state')
  controller.pause(); await access(join(controller.status().runs[0].directory, 'cancel'))
}))
test('a stop during a slow gate prevents launch and uncertain delivery is never retried', () => fixture(async (root, cwd, gate) => {
  let finish; let checks = 0; let launches = 0
  const controller = new ReviewRepair(root, async () => 'secret', async () => { launches++; throw new Error('unknown') }, async () => snapshot(), async () => {
    if (++checks > 1) return new Promise((resolve) => { finish = resolve })
    return gate
  })
  await controller.arm(authorization(cwd), ['12345'])
  const pending = controller.observe(snapshot())
  while (!finish) await new Promise((resolve) => globalThis.setTimeout(resolve, 1))
  controller.pause(); finish(gate); await pending
  assert.equal(launches, 0)
  const other = new ReviewRepair(root, async () => 'secret', async () => { launches++; throw new Error('uncertain') }, async () => snapshot(), async () => gate)
  await other.arm(authorization(cwd), ['12345']); await other.observe(snapshot()); await other.observe(snapshot())
  assert.equal(launches, 1); assert.equal(other.status().runs[0].state, 'uncertain'); assert.equal(other.status().enabled, false)
}))
test('the three-round limit is persisted across restarts and changed patches cannot start a fourth', () => fixture(async (root, cwd, gate) => {
  let current = snapshot()
  const controller = new ReviewRepair(root, async () => 'secret', async () => 'instance', async () => current, async () => gate)
  await controller.arm(authorization(cwd), ['12345'])
  for (let i = 1; i <= 3; i++) {
    current = { ...snapshot(), patchId: String(i) }; await controller.observe(current)
    const run = controller.status().runs.at(-1)
    await writeFile(join(run.directory, 'receipt.json'), JSON.stringify({ state: 'waiting', message: 'new review' }))
    controller.status()
  }
  current = { ...snapshot(), patchId: '4' }; await controller.observe(current)
  assert.equal(controller.status().runs.length, 3); assert.equal(controller.status().enabled, false); assert.match(controller.status().error, /上限/)
}))
async function workerFixture(options, run) {
  await fixture(async (root, cwd, gate) => {
    const directory = join(root, 'run'); await mkdir(directory)
    const currentSnapshot = () => options.autoSubmit ? { ...snapshot(), autoSubmit: true, manualSubmit: false, description: '#858284 test [check @reviewer]' } : snapshot()
    const task = { authorization: { ...authorization(cwd), autoReshelve: options.upload !== false, autoSubmit: options.autoSubmit === true }, snapshot: currentSnapshot(), gate, directory }
    let uploads = 0; let reads = 0; const calls = []
    const dependencies = {
      read: async () => {
        reads++
        return { ...currentSnapshot(), ...(options.submitAt && reads >= options.submitAt ? { status: 'POSTING', finalCl: '7654321' } : {}), patchId: uploads && !options.noNewPatch ? 'new-patch' : snapshot().patchId }
      },
      gate: async () => structuredClone(gate),
      codex: async (_task, phase, prompt) => {
        calls.push(phase)
        if (phase === 'review') return { passed: options.reviewPass !== false, summary: 'independent evidence' }
        assert.match(prompt, /用户授权的 P4Lab 锁例外/)
        assert.match(prompt, /非豁免并发\/锁/)
        if (options.noAction) return { status: 'no_action', summary: 'No actionable defect', changedFiles: [], validationsPassed: false, archiveComplete: false }
        await writeFile(join(cwd, 'code.cs'), 'fixed')
        return { status: 'repaired', summary: 'fixed', changedFiles: options.outOfScope ? ['other.cs'] : ['code.cs'], validationsPassed: options.validations !== false, archiveComplete: options.archive !== false }
      },
      p4: async (_cwd, args) => {
        calls.push(args)
        if (args.includes('shelve')) { uploads++; if (options.uploadError) throw new Error('timeout'); return { result: { records: [] } } }
        if (args.includes('fstat')) return { result: { records: [{ change: task.authorization.cl, action: 'edit', ...(options.uploadLock ? toolLock() : {}) }] } }
        if (args.includes('describe')) return { result: { records: [{ depotFile0: '//A1/trunk/code.cs', action0: 'edit', digest0: createHash('md5').update('fixed').digest('hex') }] } }
        return { result: { records: [{ depotFile: '//A1/trunk/code.cs' }] } }
      }
    }
    await runRepairTask(task, 'test-token-not-for-ai', dependencies)
    const receipt = JSON.parse(await readFile(join(directory, 'receipt.json'), 'utf8'))
    await assert.rejects(access(join(cwd, '.workflow/review-repair.lock')))
    await run({ receipt, calls, uploads, reads, task })
  })
}
test('worker repairs, independently reviews, uploads only exact files and confirms a new patch', () => workerFixture({}, async ({ receipt, calls, uploads }) => {
  assert.equal(receipt.state, 'waiting'); assert.equal(uploads, 1)
  assert.deepEqual(calls.filter((call) => typeof call === 'string'), ['repair', 'review'])
  const upload = calls.find((call) => Array.isArray(call) && call.includes('shelve'))
  assert.deepEqual(upload, ['run', '--execute', '--acknowledge-destructive', '--filespec', 'code.cs', '--', 'shelve', '-f', '-c', '1234567'])
  assert.ok(!calls.some((call) => Array.isArray(call) && call.includes('submit')))
}))
test('without upload authorization the independently reviewed fix stays local', () => workerFixture({ upload: false }, async ({ receipt, uploads }) => { assert.equal(receipt.state, 'ready'); assert.equal(uploads, 0) }))

test('local tool-lock exception cannot authorize an upload while the lock remains', () => workerFixture({ uploadLock: true }, async ({ receipt, uploads }) => {
  assert.equal(receipt.state, 'blocked'); assert.equal(uploads, 0); assert.match(receipt.message, /锁\/冲突/)
}))

test('platform submission after repair or immediately before upload stops the old pending', async () => {
  for (const submitAt of [2, 5]) await workerFixture({ autoSubmit: true, submitAt }, async ({ receipt, uploads }) => {
    assert.equal(receipt.state, 'blocked'); assert.equal(uploads, 0)
    assert.match(receipt.message, /提交阶段/)
  })
})

test('no actionable defect waits without review, upload or manufactured edits', () => workerFixture({ autoSubmit: true, noAction: true }, async ({ receipt, calls, uploads, task }) => {
  assert.equal(receipt.state, 'no_action'); assert.equal(uploads, 0)
  assert.deepEqual(calls, ['repair'])
  assert.equal(await readFile(join(task.authorization.cwd, 'code.cs'), 'utf8'), 'original')
}))
test('failed validation, incomplete archive, failed review or out-of-scope edits block upload', async () => {
  for (const options of [{ validations: false }, { archive: false }, { reviewPass: false }, { outOfScope: true }]) await workerFixture(options, async ({ receipt, uploads }) => { assert.equal(receipt.state, 'blocked'); assert.equal(uploads, 0) })
})
test('upload timeouts and missing new request rounds are uncertain and cannot trigger automatic retries', async () => {
  for (const options of [{ uploadError: true }, { noNewPatch: true }]) await workerFixture(options, async ({ receipt, uploads }) => { assert.equal(receipt.state, 'uncertain'); assert.equal(uploads, 1) })
})
