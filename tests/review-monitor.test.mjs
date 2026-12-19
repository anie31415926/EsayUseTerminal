import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { setTimeout } from 'node:timers'

const { Response, AbortController, structuredClone } = globalThis

async function bundle(entry) {
  const output = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm' })
  return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)
}
const { ReviewMonitor, readReviewDetail, attachMarkdown, fetchReview } = await bundle('electron/ReviewMonitor.ts')
const { parseRequestIds, validMonitorConfig, reviewReportDisposition } = await bundle('src/shared/reviewMonitor.ts')
const config = { requestIds: ['2088543'], intervalSeconds: 60 }
function detail(patch = '1795004791624') {
  return { errorCode: 0, payload: { id: 2088543, changelistId: 7501744, status: 'REVIEWING', stage: 'REVIEW', latestRequestTime: patch, requestTimes: [patch], submitter: { p4Username: 'owner' }, approvals: [], workflows: [{ name: 'AI code review', pipelines: [{ jobs: [{ jobFullName: 'AI代码review', status: 'PASSED', report: { responseContent: JSON.stringify({ data: { review_id: '2088543', patch_id: patch, status: 'queued' } }) } }] }] }] } }
}
function ai(patch = '1795004791624', result = '未发现语法问题\n\n### 测试建议') {
  return { success: true, data: { review_id: '2088543', patch_id: patch, status: 'completed', review_status: 'PASSED', content_format: 'markdown', result, updated_at: '2026-11-18T20:35:01+08:00', progress: { stage: 'ai_completed', requires_attention: false } } }
}
const snapshot = () => attachMarkdown(readReviewDetail(detail(), '2088543').snapshot, ai())
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'spark-review-monitor-'))
  const monitors = []
  const create = (read = async () => snapshot(), credential = async () => 'test-secret', settings = config) => {
    const monitor = new ReviewMonitor(root, settings, credential, read); monitors.push(monitor); return monitor
  }
  try { await run(create, root) }
  finally { for (const monitor of monitors) { monitor.stop(); await monitor.check() } await rm(root, { recursive: true, force: true }) }
}

test('only explicit positive request ids and exact P4Lab links are accepted', () => {
  assert.deepEqual(parseRequestIds('2088543 https://workflow.jn.bytedance.net/p4lab/change-requests/2088543'), ['2088543'])
  for (const bad of ['', '0', '1.2', 'https://evil.test/p4lab/change-requests/2088543', 'https://workflow.jn.bytedance.net/p4lab/change-requests/2088543?token=x']) assert.throws(() => parseRequestIds(bad))
  assert.equal(validMonitorConfig(config), true)
  for (const bad of [{ ...config, intervalSeconds: 10 }, { ...config, requestIds: [] }, { ...config, requestIds: ['1', '1'] }]) assert.equal(validMonitorConfig(bad), false)
})
test('node PASSED never substitutes for the separate AI outcome and markdown', () => {
  const parsed = readReviewDetail(detail(), '2088543')
  assert.equal(parsed.snapshot.ai, undefined)
  assert.deepEqual(parsed.aiReference, { id: '2088543', patch: '1795004791624' })
  const complete = attachMarkdown(parsed.snapshot, ai())
  assert.equal(complete.ai.status, 'completed'); assert.equal(complete.ai.verdict, 'PASSED')
  assert.match(complete.ai.markdown, /测试建议/); assert.equal(complete.ai.digest.length, 64)
  assert.throws(() => readReviewDetail(detail(), '999'), /身份/)
  const stale = detail('new'); stale.payload.workflows = detail().payload.workflows
  assert.throws(() => readReviewDetail(stale, '2088543'), /轮次/)
  assert.throws(() => attachMarkdown(parsed.snapshot, ai('old')), /轮次/)
  assert.throws(() => attachMarkdown(parsed.snapshot, ai(undefined, '')), /Markdown/)
  assert.throws(() => readReviewDetail({ errorCode: 1000 }, '2088543'), /认证/)
})

test('report content, not the verdict enum, decides assessment versus an explicit all-clear', () => {
  const classify = (markdown, verdict = 'PASSED', extra = {}) => reviewReportDisposition({ ...snapshot(), ai: { ...snapshot().ai, markdown, verdict, ...extra } })
  for (const verdict of ['IMPORTANT', 'WARN', 'CRITICAL', 'UNKNOWN', 'PASSED', '']) {
    assert.equal(classify('[WARN] 证据缺失，需要核验', verdict), 'assess')
  }
  assert.equal(classify('No findings'), 'clear')
  assert.equal(classify('未发现确认的运行时缺陷\n### 测试建议\n1. 核对上层界面'), 'clear')
  assert.equal(classify('未发现语法问题\n\n### 测试建议\n1. 核对地图'), 'clear')
  assert.equal(classify('未发现语法问题\n但回调可能失效'), 'assess')
  assert.equal(classify('未发现运行时缺陷\n[WARN] 测试覆盖不足'), 'assess')
  assert.equal(classify('未发现运行时缺陷\n存在证据缺失'), 'assess')
  assert.equal(classify('No issues\n### Test suggestions\n[WARN] Callback is unwired'), 'assess')
  assert.equal(classify('未发现问题', 'PASSED', { attention: true }), 'assess')
  assert.equal(classify('未发现问题', 'PASSED', { status: 'running' }), 'waiting')
  assert.equal(classify('', 'PASSED'), 'waiting')
  assert.equal(classify('未发现问题', 'PASSED', { digest: '' }), 'waiting')
})

test('explicit all-clear emits a visible hint once per report, including after manager reload', () => fixture(async (create) => {
  let current = snapshot()
  const monitor = create(async () => current)
  await monitor.start(); await monitor.check(); await monitor.check()
  const hints = () => monitor.status().events.filter((e) => e.message.includes('审查通过，无需回修'))
  assert.equal(hints().length, 1)
  current = { ...current, patchId: 'new-patch' }; await monitor.check()
  assert.equal(hints().length, 2)
  monitor.stop(); const reopened = create(async () => current)
  await reopened.start(); await reopened.check()
  assert.equal(reopened.status().events.filter((e) => e.message.includes('审查通过，无需回修')).length, 2)
}))

test('submission policy is explicit and unknown policy never becomes manual or automatic permission', () => {
  assert.equal(readReviewDetail(detail(), '2088543').snapshot.autoSubmit, undefined)
  for (const auto of [true, false]) {
    const body = detail(); body.payload.report = { canAutoSubmit: auto }
    body.payload.description = auto ? '#859698 fix [check @ouye]' : '#859698 fix [check --manual @*ouye]'
    const s = readReviewDetail(body, '2088543').snapshot
    assert.equal(s.autoSubmit, auto); assert.equal(s.manualSubmit, !auto)
  }
})
test('transport uses only GET and never forwards the P4Lab credential to the report service', async () => {
  const original = globalThis.fetch; const calls = []
  globalThis.fetch = async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify(calls.length === 1 ? detail() : ai()), { status: 200 }) }
  try {
    const result = await fetchReview('2088543', 'test-secret', new AbortController().signal)
    assert.equal(result.ai.verdict, 'PASSED'); assert.equal(calls.length, 2)
    assert.ok(calls.every(({ options }) => options.method === 'GET' && options.redirect === 'error'))
    assert.equal(calls[0].options.headers['PRIVATE-TOKEN'], 'test-secret')
    assert.equal(calls[1].options.headers['PRIVATE-TOKEN'], undefined)
    assert.match(calls[1].url, /patch_id=1795004791624$/)
  } finally { globalThis.fetch = original }
})
test('a large, invalid, redirected or unauthorized response cannot become a passing report', async () => {
  const original = globalThis.fetch
  try {
    for (const response of [new Response('x'.repeat(2_000_001)), new Response('<html>login</html>'), new Response('{}', { status: 401 })]) {
      globalThis.fetch = async () => response
      await assert.rejects(fetchReview('2088543', 'test-secret', new AbortController().signal))
    }
  } finally { globalThis.fetch = original }
})
test('start, real state changes, deduplication and stop retain history without secrets or auto-resume', () => fixture(async (create, root) => {
  let current = snapshot(); let reads = 0
  const monitor = create(async () => { reads++; return structuredClone(current) })
  assert.equal(monitor.status().running, false)
  await monitor.start(); await monitor.check()
  const initial = monitor.status().events.length
  await monitor.check(); assert.equal(monitor.status().events.length, initial)
  current.status = 'COMPLETED'; current.finalCl = '7521410'; current.ai.markdown = '新增意见'; current.ai.digest = 'different'
  await monitor.check()
  assert.equal(monitor.status().events.length, initial + 1)
  assert.equal(monitor.status().observations[0].snapshot.finalCl, '7521410')
  assert.throws(() => monitor.configure(config), /停止/)
  monitor.stop(); const before = reads; await monitor.check(); assert.equal(reads, before)
  const persisted = await readFile(join(root, 'review-monitor', 'state.json'), 'utf8')
  assert.ok(!persisted.includes('test-secret'))
  const reopened = create(); assert.equal(reopened.status().running, false)
  assert.equal(reopened.status().observations[0].snapshot.status, 'COMPLETED')
}))
test('only one manager owns the listener, stopping releases ownership, and stale locks recover', () => fixture(async (create, root) => {
  const first = create(); const second = create()
  await first.start(); await first.check()
  await assert.rejects(second.start(), /另一管理器/)
  assert.throws(() => second.configure(config), /另一管理器/)
  first.stop(); await second.start(); await second.check(); second.stop()
  await writeFile(join(root, 'review-monitor', 'listener.lock'), '2147483647')
  await first.start(); await first.check(); assert.equal(first.status().running, true)
}))

test('including an exact request while running preserves settings and listener ownership', () => fixture(async (create) => {
  const monitor = create(); await monitor.start(); await monitor.check()
  monitor.includeRequest('2090999'); monitor.includeRequest('2090999')
  assert.deepEqual(monitor.status().config, { requestIds: ['2088543', '2090999'], intervalSeconds: 60 })
  assert.equal(monitor.status().running, true)
  assert.throws(() => monitor.includeRequest('bad'))
}))
test('stop aborts an in-flight read and prevents stale completion or overlap', () => fixture(async (create) => {
  let finish; let calls = 0
  const monitor = create(async () => { calls++; return new Promise((resolve) => { finish = resolve }) })
  await monitor.start()
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 1))
  const pending = monitor.check(); monitor.stop()
  await assert.rejects(monitor.start(), /停止/)
  finish(snapshot()); await pending
  assert.equal(calls, 1); assert.equal(monitor.status().observations.length, 0)
  assert.equal(monitor.status().running, false); assert.equal(monitor.status().nextCheckAt, '')
}))
test('failures are visible, never dispatched, never expose unknown credential-bearing errors', () => fixture(async (create) => {
  const monitor = create(async () => { throw new Error('secret=test-secret') })
  await monitor.start(); await monitor.check()
  assert.match(monitor.status().error, /读取失败/)
  assert.ok(!JSON.stringify(monitor.status()).includes('test-secret'))
  assert.equal(monitor.status().observations.length, 0)
}))
