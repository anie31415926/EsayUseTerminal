import assert from 'node:assert/strict'
import process from 'node:process'
import console from 'node:console'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Buffer } from 'node:buffer'
import { setTimeout, clearTimeout } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { build } from 'esbuild'

const root = await mkdtemp(join(tmpdir(), 'spark-monitor-ui-'))
const safeRoot = resolve(root)
if (!safeRoot.startsWith(resolve(tmpdir()) + '\\') && !safeRoot.startsWith(resolve(tmpdir()) + '/')) throw new Error('Unsafe test cleanup target')
const shots = resolve('out/review-monitor-verification')
await mkdir(shots, { recursive: true })
const env = { ...process.env, SPARK_USER_DATA: root }
for (const key of ['ELECTRON_RUN_AS_NODE', 'SPARK_AUTO_PACK', 'SPARK_MANAGER_ONLY', 'SPARK_INSTANCE_CONFIG', 'ELECTRON_RENDERER_URL']) delete env[key]
const app = spawn(electron, [process.cwd(), '--manager', '--remote-debugging-port=0'], { env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''; app.stdout.on('data', (chunk) => { log += chunk }); app.stderr.on('data', (chunk) => { log += chunk })
let socket
async function until(check, label, timeout = 25000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const result = await check(); if (result) return result; await delay(60) }
  throw new Error(`Timed out ${label}\n${log}`)
}
try {
  const target = await until(async () => {
    try {
      const dirs = await readdir(join(root, 'window-runtimes'))
      const dir = dirs.find((item) => item.startsWith(app.pid + '-'))
      if (!dir) return false
      const [port] = (await readFile(join(root, 'window-runtimes', dir, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
      const pages = await (await globalThis.fetch(`http://127.0.0.1:${port}/json/list`)).json()
      return pages.find((page) => page.type === 'page' && page.url.includes('index.html'))
    } catch { return false }
  }, 'isolated manager endpoint')
  socket = new globalThis.WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open')
  let id = 0; const pending = new Map()
  socket.addEventListener('message', ({ data }) => {
    const r = JSON.parse(data); const call = pending.get(r.id); if (!call) return
    pending.delete(r.id); clearTimeout(call.timer)
    if (r.error) call.reject(new Error(r.error.message)); else call.resolve(r.result)
  })
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id; const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('CDP timeout')) }, 25000)
    pending.set(requestId, { resolve, reject, timer }); socket.send(JSON.stringify({ id: requestId, method, params }))
  })
  const evaluate = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
    return r.result.value
  }
  const click = (label) => evaluate(`document.querySelector('button[aria-label=${JSON.stringify(label)}]').click(); true`)
  await until(() => evaluate('!!document.querySelector(".instance-manager")'), 'manager UI')
  assert.equal(await evaluate('window.spark.listSessions().then(s => s.length)'), 0)
  assert.equal((await evaluate('window.spark.reviewMonitor.status()')).running, false)
  const bridge = await until(async () => {
    try { return JSON.parse(await readFile(join(root, 'review-monitor/bridge.json'), 'utf8')) } catch { return false }
  }, 'authenticated local review bridge')
  const bridgeCall = (command) => new Promise((resolve, reject) => {
    const client = createConnection(bridge.endpoint); let buffer = ''
    client.setEncoding('utf8'); client.on('error', reject)
    client.on('connect', () => client.write(JSON.stringify({ token: bridge.token, ...command }) + '\n'))
    client.on('data', (chunk) => { buffer += chunk; if (buffer.includes('\n')) { resolve(JSON.parse(buffer)); client.destroy() } })
  })
  assert.equal((await bridgeCall({ type: 'status' })).result.monitor.running, false)
  assert.equal((await bridgeCall({ type: 'status', token: 'invalid' })).ok, false)
  assert.equal((await bridgeCall({ type: 'register', registration: { requestId: '../invalid' } })).ok, false)
  assert.equal((await bridgeCall({ type: 'status' })).result.entries.length, 0)
  assert.equal((await bridgeCall({ type: 'listen-start' })).ok, false, 'empty config cannot start')
  assert.equal((await bridgeCall({ type: 'listen-stop', token: 'invalid' })).ok, false)
  await click('打开 P4Lab 审查监听')
  await until(() => evaluate('!!document.querySelector(".mgr-review-dialog[open]")'), 'monitor panel')
  await evaluate(`document.querySelector('input[role="switch"]').click(); true`)
  await until(() => evaluate('document.querySelector(".mgr-review-dialog .mgr-form-error").textContent.includes("1 至 20")'), 'empty config rejected')
  await evaluate(`document.querySelector('textarea[aria-label="指定 P4Lab 请求"]').value='2088543'; true`)
  await click('保存监听请求')
  await until(() => evaluate('window.spark.reviewMonitor.status().then(s => s.config.requestIds.length === 1)'), 'config persisted')
  // Complete fixture data is local; no model or terminal input is used by this test.
  await evaluate(`document.querySelector('input[role="switch"]').click(); true`)
  await until(() => evaluate('window.spark.reviewMonitor.status().then(s => s.running)'), 'listener on')
  if (process.argv.includes('--live')) {
    await until(() => evaluate('window.spark.reviewMonitor.status().then(s => s.observations[0]?.snapshot.ai?.status === "completed" || s.error)'), 'live read', 45000)
    const live = await evaluate('window.spark.reviewMonitor.status()')
    assert.equal(live.error, '')
    assert.equal(live.observations[0].snapshot.ai.verdict, 'PASSED')
    assert.match(live.observations[0].snapshot.ai.markdown, /全部 4 个 diff artifact/)
  }
  await until(() => evaluate('!document.querySelector(\'input[role="switch"]\').disabled'), 'switch ready')
  await evaluate(`document.querySelector('input[role="switch"]').click(); true`)
  await until(() => evaluate('window.spark.reviewMonitor.status().then(s => !s.running && !s.checking)'), 'listener stopped')
  const observed = await evaluate('window.spark.reviewMonitor.status()')
  // Only reads are made. A missing credential is also a valid stopped fixture outcome.
  assert.equal(observed.running, false)
  await click('关闭审查监听面板')
  await evaluate('location.reload(); true')
  await until(() => evaluate('!!document.querySelector(".instance-manager")'), 'renderer reload')
  assert.equal((await evaluate('window.spark.reviewMonitor.status()')).running, false)
  await click('打开 P4Lab 审查监听')
  await until(() => evaluate('!!document.querySelector(".mgr-review-dialog[open]")'), 'reopen panel')
  assert.equal((await evaluate('window.spark.reviewMonitor.repairStatus()')).enabled, false)
  assert.equal(await evaluate('document.querySelector(\'input[aria-label="启用指定任务自动回修"]\').checked'), false)
  assert.deepEqual(await evaluate('[...document.querySelector(\'select[aria-label="自动回修指定请求"]\').options].map(o=>o.value)'), ['2088543'])
  assert.equal(await evaluate('document.querySelector(\'input[aria-label="启用指定任务自动回修"]\').disabled'), true)
  await evaluate(`document.querySelector('input[aria-label="启用 P4Lab 监听"]').click(); true`)
  await until(() => evaluate('!document.querySelector(\'input[aria-label="启用指定任务自动回修"]\').disabled'), 'repair control available')
  await evaluate(`document.querySelector('input[aria-label="启用指定任务自动回修"]').click(); true`)
  await until(() => evaluate('document.querySelector(".mgr-review-dialog .mgr-form-error").textContent.length > 0'), 'invalid repair authorization rejected')
  assert.equal((await evaluate('window.spark.reviewMonitor.repairStatus()')).enabled, false)
  await evaluate(`document.querySelector('input[aria-label="启用 P4Lab 监听"]').click(); true`)
  await until(() => evaluate('window.spark.reviewMonitor.status().then(s => !s.running && !s.checking)'), 'stopped after invalid repair')
  assert.equal(await evaluate('window.spark.listSessions().then(s => s.length)'), 0, 'listener spawned a terminal')
  for (const width of [1280, 640, 390]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false })
    await delay(200)
    assert.equal(await evaluate('document.querySelector(".mgr-review-dialog").scrollWidth <= document.querySelector(".mgr-review-dialog").clientWidth'), true, `dialog overflow ${width}`)
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `page overflow ${width}`)
    const image = await cdp('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(shots, `review-monitor-${width}.png`), Buffer.from(image.data, 'base64'))
  }
  // Renderer-only fixture: exercise target labels without arming a real review.
  await click('关闭审查监听面板')
  const panel = await build({ entryPoints: ['src/manager/ReviewMonitorPanel.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'ReviewPanelFixture', define: { 'window.spark': 'globalThis.fixtureSpark' } })
  await evaluate(panel.outputFiles[0].text)
  await evaluate(`
    globalThis.fixtureTargets = [{ id: 'fixture-instance', name: '终端 2', pid: 90320, startedAt: 1234,
      sessions: [{ id: 'fixture-session', title: '回修执行标签', exited: false }] }];
    globalThis.fixtureSpark = {
      instances: { list: async () => globalThis.fixtureTargets },
      reviewMonitor: {
        status: async () => ({ running: false, checking: false, config: { requestIds: ['2093653'], intervalSeconds: 60 },
          lastCheckedAt: '', nextCheckAt: '', error: '', observations: [], events: [],
          dispatch: { bindings: [{ requestId: '2093653', ticket: '858284', cl: '7526823', instanceId: 'fixture-instance',
            instanceStartedAt: 1234, sessionId: 'fixture-session', threadId: '01a1f3fa-3d5a-74a3-89d2-6ea3f8cdb48d', enabled: true,
            activation: { source: 'cli', at: '2026-11-20T06:00:00Z' } }],
            jobs: [{ requestId: '2093653', state: 'queued', message: '等待原会话空闲' },
              { requestId: 'unrelated', state: 'blocked', message: 'UNRELATED_JOB_MUST_NOT_APPEAR' }] } }),
        repairStatus: async () => ({ enabled: false, runs: [], error: '' })
      }
    };
    globalThis.fixturePanel = new ReviewPanelFixture.ReviewMonitorPanel();
    document.body.append(fixturePanel.button); fixturePanel.button.click(); true
  `)
  await until(() => evaluate('document.querySelector(".mgr-review-dialog[open]")?.textContent.includes("窗口 #90320")'), 'exact dispatch target label')
  const dispatchText = await evaluate('document.querySelector(".mgr-review-dialog").textContent')
  assert.match(dispatchText, /终端 2/); assert.match(dispatchText, /回修执行标签/)
  assert.ok(!dispatchText.includes('UNRELATED_JOB_MUST_NOT_APPEAR'))
  assert.match(await evaluate('document.querySelector(\'select[aria-label="自动派单原实例标签"]\').value'), /fixture-instance\/fixture-session/)
  for (const width of [1280, 390]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false })
    await evaluate('document.querySelector(\'input[aria-label="启用原终端自动派单"]\').closest("section").scrollIntoView({block:"center"}); true')
    await delay(100)
    assert.equal(await evaluate('document.querySelector(".mgr-review-dialog").scrollWidth <= document.querySelector(".mgr-review-dialog").clientWidth'), true, `bound target overflow ${width}`)
    const shot = await cdp('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(shots, `review-dispatch-target-${width}.png`), Buffer.from(shot.data, 'base64'))
  }
  await evaluate('fixtureTargets[0].name = "终端 2 已改名"; true')
  await until(() => evaluate('document.querySelector(".mgr-review-dialog").textContent.includes("终端 2 已改名")'), 'live target rename')
  await evaluate('globalThis.fixtureTargets = []; true')
  await until(() => evaluate('document.querySelector(".mgr-review-dialog").textContent.includes("原终端已关闭")'), 'closed target shown without fallback')
  await evaluate('fixturePanel.dispose(); fixturePanel.button.remove(); true')
  await click('打开 P4Lab 审查监听')
  await until(() => evaluate('!!document.querySelector(".mgr-review-dialog[open]")'), 'restore monitor panel')
  await evaluate(`document.querySelector('input[role="switch"]').click(); true`)
  await until(() => evaluate('window.spark.reviewMonitor.status().then(s => s.running)'), 'on before owner close')
  assert.equal((await bridgeCall({ type: 'listen-stop' })).result.running, false)
  await until(async () => !(await bridgeCall({ type: 'status' })).result.monitor.checking, 'bridge stop drained')
  assert.equal((await bridgeCall({ type: 'listen-start' })).result.running, true)
  assert.equal((await bridgeCall({ type: 'status' })).result.dispatch.bindings.some((b) => b.enabled), false)
  console.log(JSON.stringify({ passed: true, running: false, noTerminalSpawned: true, screenshots: shots }))
  await evaluate('window.spark.window.close()')
  await until(() => app.exitCode !== null, 'manager exit')
  assert.equal(JSON.parse(await readFile(join(root, 'review-monitor', 'state.json'), 'utf8')).running, false)
  await assert.rejects(access(join(root, 'review-monitor', 'listener.lock')))
} finally {
  socket?.close()
  if (app.exitCode === null) app.kill()
  await delay(500)
  await rm(safeRoot, { recursive: true, force: true })
}
