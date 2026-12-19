import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn, execFileSync } from 'node:child_process'
import console from 'node:console'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { URL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { setTimeout, clearTimeout } from 'node:timers'
import { createCodexTestHome } from './codex-test-home.mjs'
import { createStartupMonitor, stopFailedStartup } from '../scripts/window-startup.mjs'

const executable = resolve(process.argv[2])
const data = await mkdtemp(join(tmpdir(), 'spark-packaged-lifecycle-'))
const codexHome = await createCodexTestHome(data, process.cwd())
const env = { ...codexHome.env, SPARK_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
delete env.SPARK_AUTO_PACK
delete env.ELECTRON_RENDERER_URL
if (process.argv.includes('--windows-powershell')) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = (env[pathKey] ?? '').split(';').filter((directory) => !existsSync(join(directory, 'pwsh.exe'))).join(';')
}
let stalledServer
if (process.argv.includes('--startup-stall')) {
  stalledServer = createServer((socket) => { socket.on('error', () => {}); socket.resume() })
  await new Promise((resolve) => stalledServer.listen(0, '127.0.0.1', resolve))
  env.ELECTRON_RENDERER_URL = `http://127.0.0.1:${stalledServer.address().port}/`
} else if (process.argv.includes('--startup-failure')) {
  env.ELECTRON_RENDERER_URL = 'file:///C:/spark-regression-missing-renderer/index.html'
}
if (process.argv.includes('--pack')) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = `${data};${env[pathKey] ?? ''}`
  env.SPARK_PACK_RESULT = join(data, 'pack-result.json')
  await writeFile(join(data, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "${resolve('tests/fixtures/pack-composer.mjs')}"\r\n`)
}
const sourceLaunch = process.argv.includes('--source')
const silentLaunch = process.argv.includes('--silent-source')
if (process.argv.includes('--legacy-settings')) {
  assert.ok(sourceLaunch, '--legacy-settings requires a source Electron executable')
  const legacy = spawn(executable, [resolve('tests/fixtures/legacy-profile.mjs')], { env, stdio: 'inherit', windowsHide: true })
  assert.equal((await once(legacy, 'exit'))[0], 0, 'Unable to create legacy preferences')
}
let debugPort = 0
if (silentLaunch) {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  debugPort = server.address().port
  await new Promise((resolve) => server.close(resolve))
}
const app = spawn(executable, [...(sourceLaunch || silentLaunch ? [process.cwd() + '\\'] : []), `--remote-debugging-port=${debugPort}`], { env, windowsHide: true, detached: silentLaunch, stdio: silentLaunch ? 'ignore' : ['ignore', 'pipe', 'pipe'] })
const exited = once(app, 'exit')
let output = ''
app.stdout?.on('data', (chunk) => { output += chunk })
app.stderr?.on('data', (chunk) => { output += chunk })
const clients = []
const resources = []
const instances = new Set()
const processStarts = new Map()
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function lifecycleEvents() {
  try { return (await readFile(join(data, 'lifecycle.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)) }
  catch { return [] }
}
async function newInstance(previous) {
  const known = new Set(previous)
  return until(async () => {
    const events = await lifecycleEvents()
    const started = events.find((event) => event.phase === 'started' && !known.has(event.pid))
    if (!started) return null
    if (!instances.has(started.pid)) {
      instances.add(started.pid)
      if (alive(started.pid)) descendants(started.pid)
    }
    if (!events.some((event) => event.pid === started.pid && event.phase === 'window-ready')) return null
    try {
      const [port, path] = (await readFile(join(started.detail, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
      const endpoint = `http://127.0.0.1:${port}`
      const targets = await (await globalThis.fetch(`${endpoint}/json/list`)).json()
      const target = targets.find((item) => item.type === 'page' && !item.url.includes('Preferences'))
      if (target) return { pid: started.pid, endpoint, target, debuggerPath: path }
    } catch { /* Chromium has not published its debugger port yet. */ }
    return null
  })
}
async function visibleWindow(pid) {
  return until(() => {
    const query = `Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue | Select-Object MainWindowTitle,@{n='handle';e={$_.MainWindowHandle.ToInt64()}} | ConvertTo-Json -Compress`
    const result = execFileSync('powershell.exe', ['-NoProfile', '-Command', query], { windowsHide: true, encoding: 'utf8', timeout: 5000 }).trim()
    const state = result ? JSON.parse(result) : null
    return state?.handle && state.MainWindowTitle ? state : null
  })
}
function descendants(pid) {
  const script = `$all = @(Get-CimInstance Win32_Process); $ids = [System.Collections.Generic.HashSet[uint32]]::new(); [void]$ids.Add(${Number(pid)}); do { $added = $false; foreach ($p in $all) { if ($ids.Contains([uint32]$p.ParentProcessId) -and $ids.Add([uint32]$p.ProcessId)) { $added = $true } } } while ($added); @($all | Where-Object { $ids.Contains([uint32]$_.ProcessId) } | ForEach-Object { @{ pid = $_.ProcessId; start = $_.CreationDate.ToUniversalTime().Ticks.ToString() } }) | ConvertTo-Json -Compress`
  const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 5000 }) || '[]')
  const processes = Array.isArray(result) ? result : [result]
  for (const item of processes) processStarts.set(item.pid, item.start)
  return processes.map(item => item.pid)
}
function treeExited(pids) {
  const remaining = pids.filter(alive)
  if (!remaining.length) return true
  // Windows reuses PIDs quickly; a new unrelated process is not a leaked child.
  const script = `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -in @(${remaining.join(',')}) } | ForEach-Object { @{ pid = $_.ProcessId; start = $_.CreationDate.ToUniversalTime().Ticks.ToString() } }) | ConvertTo-Json -Compress`
  const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 5000 }) || '[]')
  const processes = Array.isArray(result) ? result : [result]
  return processes.every(item => processStarts.has(item.pid) && processStarts.get(item.pid) !== item.start)
}
instances.add(app.pid)
if (alive(app.pid)) descendants(app.pid)
const pause = () => delay(30)
async function until(check) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    try {
      const result = await check()
      if (result) return result
    } catch (error) {
      if (!error.message.includes('Execution context was destroyed') && error.cause?.code !== 'ECONNREFUSED') throw error
    }
    await pause()
  }
  throw new Error(`Packaged lifecycle test timed out\n${output}`)
}
async function connect(target) {
  const socket = new globalThis.WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const reply = JSON.parse(event.data)
    const request = pending.get(reply.id)
    if (!request) return
    pending.delete(reply.id)
    clearTimeout(request.timer)
    if (reply.error) request.reject(new Error(reply.error.message))
    else request.resolve(reply.result)
  })
  socket.addEventListener('close', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Window closed')) }
    pending.clear()
  })
  clients.push(socket)
  const command = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP command timed out: ${method}`)) }, 30000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  evaluate.command = command
  return evaluate
}
async function verifyTabHover(evaluate, closeButton = false) {
  await until(async () => (await evaluate('window.spark?.listSessions()'))?.length)
  await until(() => evaluate('!!document.querySelector(".tab[data-id]")'))
  await evaluate('window.originalTab = document.querySelector(".tab[data-id]"); document.getElementById("btn-new-tab").click(); true')
  const id = await until(() => evaluate('document.querySelector(".tab.active")?.dataset.id !== window.originalTab.dataset.id && document.querySelector(".tab.active")?.dataset.id'))
  await evaluate(`window.tabTitleOutput = ''; window.offTabTitle = window.spark.onData(${JSON.stringify(id)}, text => { window.tabTitleOutput += text }); true`)
  await until(() => evaluate("window.tabTitleOutput.includes('>')"))
  // Creation may rebuild the strip once; retain the old session's current node before streaming.
  const point = await evaluate(`(() => {
    window.originalTab = document.querySelector('.tab[data-id="' + window.originalTab.dataset.id + '"]');
    window.hoverTarget = ${closeButton ? "window.originalTab.querySelector('.tab-close')" : 'window.originalTab'};
    const rect = window.hoverTarget.getBoundingClientRect();
    return { x: rect.left + ${closeButton ? 'rect.width / 2' : '30'}, y: rect.top + rect.height / 2 };
  })()`)
  await evaluate.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  await delay(200)
  assert.ok(await evaluate('window.hoverTarget.matches(":hover")'), 'mouse did not hover the intended target')
  const style = await evaluate('JSON.stringify([getComputedStyle(window.hoverTarget).opacity, getComputedStyle(window.hoverTarget).backgroundColor, getComputedStyle(window.hoverTarget).color])')
  const command = "1..12 | ForEach-Object { [Console]::Write(([char]27).ToString() + ']0;Codex working ' + $_ + [char]7); Start-Sleep -Milliseconds 80 }; Write-Output ('TITLE_'+'READY')\r"
  await evaluate(`window.spark.write(${JSON.stringify(id)}, ${JSON.stringify(command)})`)
  for (let i = 0; i < 8; i++) {
    await delay(100)
    assert.ok(await evaluate('window.hoverTarget.isConnected && window.hoverTarget.matches(":hover")'), 'streaming titles replaced the hovered target')
    assert.equal(await evaluate('JSON.stringify([getComputedStyle(window.hoverTarget).opacity, getComputedStyle(window.hoverTarget).backgroundColor, getComputedStyle(window.hoverTarget).color])'), style, 'hovered target kept changing appearance')
  }
  await until(() => evaluate("window.tabTitleOutput.includes('TITLE_READY')"))
  assert.ok(await evaluate('document.querySelector(".tab.active .tab-title").textContent.includes("Codex working")'), 'native shell titles never reached the tab bar')
  await evaluate('window.offTabTitle(); true')
  console.log(`PASS packaged EXE keeps the original ${closeButton ? 'close button' : 'tab'} hovered during continuous native shell title updates`)
}
async function occupy(evaluate, name) {
  const session = await until(async () => (await evaluate('window.spark?.listSessions()'))?.[0])
  const file = join(data, `${name}.json`)
  const quote = (value) => `'${value.replaceAll("'", "''")}'`
  const command = `& ${quote(process.execPath)} ${quote(resolve('tests/fixtures/session-child.mjs'))} parent ${quote(file)}\r`
  await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)})`)
  const resource = await until(async () => { try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null } })
  resources.push(resource)
  assert.ok(alive(resource.parent) && alive(resource.child))
  return resource
}
async function assertReleased(resource) {
  await until(() => !alive(resource.parent) && !alive(resource.child))
  await until(async () => {
    const server = createServer()
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(resource.port, '127.0.0.1', resolve)
      })
      return true
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
      return false
    } finally { await new Promise((resolve) => server.close(() => resolve())) }
  })
}
async function verifyInputSwitch(evaluate) {
  const session = await until(() => evaluate('window.spark?.listSessions().then(sessions => sessions.find(session => session.id === document.querySelector(".tab.active")?.dataset.id))'))
  await evaluate('document.querySelector(".input-editor:not([hidden]) .input-editor-terminal")?.click(); true')
  await evaluate(`window.inputTestOutput = ''; window.offInputTest = window.spark.onData(${JSON.stringify(session.id)}, text => { window.inputTestOutput += text }); undefined`)
  const command = "1..350 | ForEach-Object { Write-Output ('history ' + $_) }; Write-Output ('INPUT_'+'READY')\r"
  await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)})`)
  await until(() => evaluate("window.inputTestOutput.includes('INPUT_READY')"))
  if (process.argv.includes('--codex')) {
    const launch = await codexHome.command(`codex --cd '${process.cwd().replaceAll("'", "''")}'`) + '\r'
    await evaluate(`window.inputTestOutput = ''; window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(launch)})`)
    await until(() => evaluate("window.inputTestOutput.includes('›')"))
    await delay(500)
  }
  await delay(150)
  const toggle = "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true })); true"
  const snapshot = `(() => {
    const viewport = document.querySelector('.session-host:not([style*="display: none"]) .xterm-viewport');
    return { top: viewport.scrollTop, maximum: viewport.scrollHeight - viewport.clientHeight,
      parents: ['#app', '#terminal-host', '.session-host', '.xterm'].map(selector => document.querySelector(selector).scrollTop) };
  })()`
  for (const history of [false, true]) {
    await evaluate(toggle)
    await until(() => evaluate("!!document.querySelector('.input-editor:not([hidden])')"))
    await delay(100)
    await evaluate(`(() => {
      const track = document.querySelector('.scrollbar-track');
      const rect = track.getBoundingClientRect();
      track.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientY: rect.top + rect.height * ${history ? '0.3' : '1'} }));
      window.dispatchEvent(new MouseEvent('mouseup'));
      return true;
    })()`)
    await delay(100)
    const before = await evaluate(snapshot)
    await evaluate("document.querySelector('.input-editor:not([hidden]) .input-editor-terminal').click(); true")
    await delay(150)
    const after = await evaluate(snapshot)
    assert.ok(history ? Math.abs(before.top - after.top) < 2 : Math.abs(after.top - after.maximum) < 2,
      `input switch changed viewport: ${JSON.stringify({ before, after })}`)
    assert.deepEqual(after.parents, [0, 0, 0, 0], 'input switch scrolled a parent container')
  }
  await evaluate('window.offInputTest(); true')
  if (process.argv.includes('--codex')) {
    await evaluate(`window.spark.write(${JSON.stringify(session.id)}, '\\x03')`)
    await delay(250)
    await evaluate(`window.spark.write(${JSON.stringify(session.id)}, '\\x03')`)
    await delay(500)
  }
  console.log('PASS packaged EXE input mode switches preserve both latest output and historical scroll position')
}
async function verifyDraftOutput(evaluate) {
  const session = await until(() => evaluate('window.spark.listSessions().then(sessions => sessions.find(item => item.id === document.querySelector(".tab.active")?.dataset.id))'))
  await evaluate(`window.draftOutput = ''; window.offDraftOutput = window.spark.onData(${JSON.stringify(session.id)}, text => { window.draftOutput += text }); true`)
  const seed = "1..360 | ForEach-Object { Write-Output ('seed ' + $_) }; Write-Output ('DRAFT_'+'READY')\r"
  await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(seed)})`)
  await until(() => evaluate("window.draftOutput.includes('DRAFT_READY')"))
  await delay(150)
  await evaluate(`document.querySelector('.session-host:not([style*="display: none"]) textarea').dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); true`)
  await until(() => evaluate("!!document.querySelector('.input-editor:not([hidden]) textarea')"))
  const command = "1..100 | ForEach-Object { Write-Output ('sent ' + $_) }; Write-Output ('DRAFT_'+'SENT')"
  await evaluate(`(() => { const input = document.querySelector('.input-editor:not([hidden]) textarea'); input.value = ${JSON.stringify(command)}; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true })); return true })()`)
  await until(() => evaluate("window.draftOutput.includes('DRAFT_SENT')"))
  await delay(250)
  const viewport = await evaluate(`(() => { const el = document.querySelector('.session-host:not([style*="display: none"]) .xterm-viewport'); return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight } })()`)
  assert.ok(viewport.top >= viewport.max - 2, `draft submit left terminal above latest output: ${JSON.stringify(viewport)}`)
  await evaluate('window.offDraftOutput(); true')
  console.log('PASS packaged EXE keeps latest output visible after sending from the application input')
}
async function verifyPackSubmit(evaluate) {
  await until(async () => (await evaluate('window.spark?.listSessions()'))?.length)
  const before = (await evaluate('window.spark.listSessions()')).length
  const previousId = await evaluate('document.querySelector(".tab.active")?.dataset.id')
  await evaluate(`(() => {
    const input = document.querySelector('#workspace-bar input');
    input.value = ${JSON.stringify(process.cwd())};
    document.querySelector('[data-act="go"]').click();
    return true;
  })()`)
  await until(async () => (await evaluate('window.spark.listSessions()')).length > before)
  const currentId = await until(() => evaluate(`document.querySelector('.tab.active')?.dataset.id !== ${JSON.stringify(previousId)} && document.querySelector('.tab.active')?.dataset.id`))
  const tabCount = await evaluate('window.spark.listSessions().then(sessions => sessions.length)')
  await evaluate(`document.getElementById('pack-select').value = 'codex-a1-full-access'; document.getElementById('pack-launch').click(); true`)
  const result = await until(async () => {
    try { return JSON.parse(await readFile(env.SPARK_PACK_RESULT, 'utf8')) }
    catch { return null }
  })
  const { build } = await import('esbuild')
  const bundled = await build({ entryPoints: ['src/presets/builtin.ts'], bundle: true, write: false, format: 'esm' })
  const { BUILTIN_PACKS } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
  assert.equal(result.text, BUILTIN_PACKS[0].injectText, 'content pack prompt changed or was truncated')
  assert.equal(result.submissions, 1, 'content pack was not submitted exactly once')
  assert.equal(await evaluate('document.querySelector(".tab.active").dataset.id'), currentId, 'pack switched to a different tab')
  assert.equal(await evaluate('window.spark.listSessions().then(sessions => sessions.length)'), tabCount, 'pack created an extra tab')
  await delay(750)
  assert.equal(JSON.parse(await readFile(env.SPARK_PACK_RESULT, 'utf8')).submissions, 1, 'content pack sent a delayed second Enter')
  assert.ok(await evaluate('!!document.querySelector(".input-editor:not([hidden])")'), 'content pack never finished enabling the application input')
  await until(() => evaluate('document.getElementById("workspace-bar").hidden'))
  assert.equal(await evaluate('document.getElementById("btn-workspace-toggle").getAttribute("aria-expanded")'), 'false', 'successful pack did not collapse the workspace row')
  const longDraft = 'LOCAL_START\n\n' + '长文本 😀 "quotes" $value `literal`\r\n'.repeat(2000) + '\nLOCAL_END'
  const localStart = Date.now()
  await evaluate(`(() => {
    const editor = document.querySelector('.input-editor:not([hidden]) textarea');
    editor.value = ${JSON.stringify(longDraft)};
    editor.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }));
    return true;
  })()`)
  const localResult = await until(async () => {
    const result = JSON.parse(await readFile(env.SPARK_PACK_RESULT, 'utf8'))
    return result.submissions === 2 && result
  })
  assert.equal(localResult.text.replace(/\r\n/g, '\n'), longDraft.replace(/\r\n/g, '\n'), 'local composer split or truncated a long draft')
  const localMs = Date.now() - localStart
  await until(() => evaluate('document.querySelector(".input-editor:not([hidden]) textarea").value === ""'))
  await delay(500)
  assert.equal(JSON.parse(await readFile(env.SPARK_PACK_RESULT, 'utf8')).submissions, 2, 'local composer sent an extra Enter')
  await evaluate('document.getElementById("btn-workspace-toggle").click(); true')
  assert.equal(await evaluate('document.querySelector("#workspace-bar input").value'), process.cwd(), 'reopening the workspace lost the applied directory')
  const packStart = Date.now()
  await evaluate("document.getElementById('pack-launch').click(); true")
  const workingPack = await until(async () => {
    const result = JSON.parse(await readFile(env.SPARK_PACK_RESULT, 'utf8'))
    return result.submissions === 3 && result
  })
  assert.equal(workingPack.text, BUILTIN_PACKS[0].injectText, 'working Codex pack was split or truncated')
  assert.equal(await evaluate('window.spark.listSessions().then(sessions => sessions.length)'), tabCount, 'working Codex pack created another tab')
  await until(() => evaluate('document.getElementById("workspace-bar").hidden && !document.getElementById("pack-launch").disabled'))
  console.log(`PASS working composer accepts long manual input (${localMs}ms) and a full pack (${Date.now() - packStart}ms) without any idle notification`)
  await evaluate(`(() => {
    const editor = document.querySelector('.input-editor:not([hidden]) textarea');
    editor.value = '保留的待发送草稿\\nSecond line';
    editor.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
    const search = document.querySelector('.findbar-input');
    search.value = 'no-match-audit';
    search.dispatchEvent(new Event('input'));
    return true;
  })()`)
  await delay(100)
  if (!process.argv.includes('--skip-screenshots')) {
    const interactionShot = await evaluate.command('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(resolve(executable, '..', '..'), 'interaction-audit.png'), Buffer.from(interactionShot.data, 'base64'))
  }
  for (const width of [640, 1280]) {
    await evaluate.command('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false })
    await delay(200)
    assert.ok(await evaluate(`(() => {
      const feedback = document.querySelector('.operation-feedback');
      const action = feedback.querySelector('button').getBoundingClientRect();
      const message = feedback.querySelector('span').getBoundingClientRect();
      const terminal = document.querySelector('#terminal-host').getBoundingClientRect();
      const editor = document.querySelector('.input-editor:not([hidden])').getBoundingClientRect();
      const search = document.querySelector('.findbar').getBoundingClientRect();
      const workspace = document.querySelector('#workspace-bar').getBoundingClientRect();
      return (feedback.hidden || (message.right <= action.left && action.right <= innerWidth)) && terminal.bottom <= editor.top && search.top >= workspace.bottom && search.bottom <= terminal.top && document.documentElement.scrollWidth <= innerWidth;
    })()`), `operation feedback overlaps content at width ${width}`)
    if (!process.argv.includes('--skip-screenshots')) {
      const shot = await evaluate.command('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(resolve(executable, '..', '..'), `interaction-audit-${width}.png`), Buffer.from(shot.data, 'base64'))
    }
  }
  await evaluate.command('Emulation.clearDeviceMetricsOverride')
  await evaluate(`(() => {
    document.querySelector('.findbar-input').dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }));
    document.querySelector('.input-editor:not([hidden]) textarea').value = '';
    return true;
  })()`)
  const packId = await evaluate('document.querySelector(".tab.active").dataset.id')
  await evaluate(`window.spark.write(${JSON.stringify(packId)}, '\\x03')`)
  await delay(500)
  await evaluate('document.querySelector(".tab.active .tab-close").click(); true')
  await delay(1250)
  console.log('PASS packaged EXE submits the full content pack exactly once despite continuous composer redraws (local fixture)')
  console.log('PASS packaged EXE transfers a long application-input draft without truncation and submits exactly once (local fixture)')
}
async function verifyTextRendering(evaluate) {
  const session = await until(async () => (await evaluate('window.spark?.listSessions()'))?.[0])
  await evaluate(`window.renderOutput = ''; window.offRenderOutput = window.spark.onData(${JSON.stringify(session.id)}, text => { window.renderOutput += text }); true`)
  await until(() => evaluate("window.renderOutput.includes('>')"))
  const sample = '中文渲染检查 Mixed ASCII 0123456789'
  const command = `1..200 | ForEach-Object { Write-Output ('history ' + $_) }; [Console]::Write(([char]27).ToString() + '[32m${sample}' + [char]27 + '[0m'); Write-Output ''; Write-Output ('RENDER_'+'READY')\r`
  await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)})`)
  await until(() => evaluate("window.renderOutput.includes('RENDER_READY')"))
  await until(() => evaluate(`document.querySelector('.session-host .xterm-rows')?.textContent.includes(${JSON.stringify(sample)})`))
  await evaluate("window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); true")
  await delay(150)
  assert.equal(await evaluate("document.querySelectorAll('.session-host canvas').length"), 0, 'packaged terminal still uses GPU text surfaces')
  assert.ok(await evaluate(`document.querySelector('.session-host .xterm-rows')?.textContent.includes(${JSON.stringify(sample)})`), 'focus repaint damaged multilingual text')
  const screenshot = await evaluate.command('Page.captureScreenshot', { format: 'png' })
  const screenshotPath = join(resolve(executable, '..', '..'), 'terminal-rendering.png')
  await writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'))
  await evaluate('window.offRenderOutput(); true')
  console.log(`PASS packaged EXE uses DOM text rendering for multilingual output after window focus; screenshot: ${screenshotPath}`)
}
async function verifyCodexDraft(evaluate) {
  const { build } = await import('esbuild')
  const bundled = await build({ entryPoints: ['src/presets/builtin.ts'], bundle: true, write: false, format: 'esm' })
  const { BUILTIN_PACKS } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
  const session = await until(async () => (await evaluate('window.spark?.listSessions()'))?.[0])
  await evaluate(`window.codexPasteOutput = document.querySelector('.session-host .xterm-rows')?.textContent || ''; window.offCodexPaste = window.spark.onData(${JSON.stringify(session.id)}, text => { window.codexPasteOutput += text }); true`)
  await until(() => evaluate("window.codexPasteOutput.includes('>')"))
  const command = await codexHome.command(`codex --no-daemon --dangerously-bypass-approvals-and-sandbox --cd '${process.cwd().replaceAll("'", "''")}'`) + '\r'
  await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)})`)
  await until(() => evaluate("window.codexPasteOutput.includes('›')"))
  await delay(1000)
  const transfer = await build({
    stdin: { contents: "import { NativeDraftTransfer } from './src/terminal/NativeDraftTransfer'; window.TestDraftTransfer = NativeDraftTransfer", resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife'
  })
  await evaluate(transfer.outputFiles[0].text)
  await evaluate(`(() => {
    window.draftTransfer = new window.TestDraftTransfer({
      onWriteParsed: cb => ({ dispose: window.spark.onData(${JSON.stringify(session.id)}, text => {
        if (text.includes('\\x1b[?2004l')) { window.draftTransfer.term.modes.bracketedPasteMode = false; cb() }
        if (text.includes('\\x1b[?2004h')) window.draftTransfer.term.modes.bracketedPasteMode = true;
        cb();
      }) }),
      parser: { registerCsiHandler: (_id, cb) => ({ dispose: window.spark.onData(${JSON.stringify(session.id)}, text => { if (text.includes('\\x1b[?2004l')) cb([2004]) }) }) },
      modes: { bracketedPasteMode: true },
      onData: () => ({ dispose() {} }),
      input: text => window.spark.write(${JSON.stringify(session.id)}, text)
    }, (id, text) => window.spark.completeEdit(${JSON.stringify(session.id)}, id, text));
    window.offTransferOpen = window.spark.onEdit(${JSON.stringify(session.id)}, request => window.draftTransfer.handleOpen(request));
    window.offTransferClose = window.spark.onEditClosed(${JSON.stringify(session.id)}, id => window.draftTransfer.handleClose(id));
    return true;
  })()`)
  for (const text of [BUILTIN_PACKS[0].injectText, 'START\n\n' + '长文本 😀 "quotes" $value `literal`\r\n'.repeat(2000) + '\nEND']) {
    try { await evaluate(`window.draftTransfer.replace(${JSON.stringify(text)})`) }
    catch (error) { console.error((await evaluate('window.codexPasteOutput')).slice(-5000)); throw error }
    // Read the actual draft through Codex's editor interface. Never send Enter to Codex.
    await evaluate(`window.spark.write(${JSON.stringify(session.id)}, '\\x07')`)
    try {
      await until(() => evaluate('!!document.querySelector(".native-draft-editor[open]")'))
    } catch (error) {
      console.error((await evaluate('window.codexPasteOutput')).slice(-12000))
      throw error
    }
    const actual = await evaluate('document.querySelector(".native-draft-editor[open] textarea").value')
    assert.equal(actual.replace(/\r\n/g, '\n'), text.replace(/\r\n/g, '\n'), `Codex native draft was truncated: ${actual.length}/${text.length}`)
    await evaluate('document.querySelector(".native-draft-editor[open] textarea").value = ""; document.querySelector(".native-draft-editor[open] footer button:last-child").click(); true')
    await until(() => evaluate('!document.querySelector(".native-draft-editor[open]")'))
    await delay(500)
  }
  await evaluate('window.offTransferOpen(); window.offTransferClose(); window.draftTransfer.dispose(); true')
  await evaluate(`window.spark.kill(${JSON.stringify(session.id)}); window.offCodexPaste(); true`)
  await until(async () => !(await evaluate('window.spark.listSessions()')).some((item) => item.id === session.id))
  await evaluate('document.getElementById("btn-new-tab").click(); true')
  console.log('PASS real Codex native draft matches the full content pack without submitting a model request')
}
async function verifyRealPackDraft(evaluate) {
  await until(async () => (await evaluate('window.spark?.listSessions()'))?.length)
  const { build } = await import('esbuild')
  const packBundle = await build({ entryPoints: ['src/presets/builtin.ts'], bundle: true, write: false, format: 'esm' })
  const { BUILTIN_PACKS } = await import(`data:text/javascript;base64,${Buffer.from(packBundle.outputFiles[0].text).toString('base64')}`)
  const launchCommand = await codexHome.command(BUILTIN_PACKS[0].launchCommand)
  const bundled = await build({
    stdin: { contents: `
      import { TerminalSession } from './src/terminal/TerminalSession';
      import { launchPack } from './src/presets/launch';
      import { BUILTIN_PACKS } from './src/presets/builtin';
      window.realPackDraft = async (cwd, shell) => {
        const session = new TerminalSession({ shellPath: shell });
        for (const host of document.querySelectorAll('.session-host')) host.style.display = 'none';
        document.getElementById('terminal-host').append(session.host);
        session.show();
        await session.start(cwd);
        // A standalone Windows PowerShell harness does not handle terminal probe replies.
        // Clear only its startup probe input; no Codex key or draft has been sent yet.
        await new Promise(resolve => setTimeout(resolve, 1200));
        session.term.input('\\x03', false);
        await new Promise(resolve => setTimeout(resolve, 100));
        for (const id of [10, 11, 12]) session.term.parser.registerOscHandler(id, data => data === '?');
        const controller = { active: () => session, all: () => [session] };
        window.realPackSession = session;
        const progress = [];
        const result = await launchPack(controller, shell, { ...BUILTIN_PACKS[0], launchCommand: ${JSON.stringify(launchCommand)}, autoSubmit: false, readyTimeoutMs: 20000 }, cwd, {
          onProgress: message => progress.push(message), onError: message => progress.push(message)
        });
        const buffer = session.term.buffer.active;
        return { result, progress, cols: session.term.cols, cursor: [buffer.cursorX, buffer.cursorY], lines: Array.from({length: buffer.length}, (_, i) => ({text: buffer.getLine(i).translateToString(true), wrapped: buffer.getLine(i).isWrapped})) };
      };
    `, resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife', loader: { '.css': 'empty' }
  })
  await evaluate(bundled.outputFiles[0].text)
  const shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  const cwd = process.argv.includes('--project-workspace') ? 'C:\\workflow\\Project-A1-ejj-kehuduan-nieteng-trunk' : process.cwd()
  const result = await evaluate(`window.realPackDraft(${JSON.stringify(cwd)}, ${JSON.stringify(shell)})`)
  assert.equal(result.result, 'success', `real pack startup failed: ${JSON.stringify(result)}`)
  await evaluate("window.realPackSession.term.input('\\x07', false); true")
  await until(() => evaluate('!!document.querySelector(".native-draft-editor[open]")'))
  const actual = await evaluate('document.querySelector(".native-draft-editor[open] textarea").value')
  assert.equal(actual.replace(/\r\n/g, '\n'), BUILTIN_PACKS[0].injectText.replace(/\r\n/g, '\n'))
  await evaluate("window.realPackSession.dispose(); for (const host of document.querySelectorAll('.session-host')) host.style.display = 'block'; true")
  await delay(1200)
  console.log('PASS prepared Windows PowerShell launches real Codex and transfers the full draft on stable idle, without a post-launch delay or model submission')
}
try {
  if (process.argv.includes('--startup-stall') || process.argv.includes('--startup-failure')) {
    const watchdog = setTimeout(() => { try { app.kill() } catch { /* Test timeout only. */ } }, 22000)
    const [code] = await exited
    clearTimeout(watchdog)
    assert.equal(code, 0, `hidden startup failure did not cleanly exit: ${output}`)
    const events = (await readFile(join(data, 'lifecycle.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.ok(events.some((event) => event.phase === (stalledServer ? 'window-startup-timeout' : 'window-load-failed')))
    assert.ok(events.some((event) => event.phase === 'cleanup-completed') && events.some((event) => event.phase === 'exited'))
    console.log(`PASS ${stalledServer ? 'stalled' : 'failed'} startup closes its hidden window and exits after cleanup`)
  } else {
  const endpoint = silentLaunch ? await until(async () => {
    try { return (await (await globalThis.fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()).webSocketDebuggerUrl }
    catch { return null }
  }) : await until(() => output.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1])
  const list = async () => (await globalThis.fetch(new URL('/json/list', endpoint.replace('ws:', 'http:')))).json()
  await until(async () => (await lifecycleEvents()).some((event) => event.pid === app.pid && event.phase === 'preferences-ready'))
  const target = await until(async () => (await list()).find((target) => target.type === 'page'))
  const first = await connect(target)
  await visibleWindow(app.pid)
  instances.add(app.pid)
  if (process.argv.includes('--legacy-settings')) {
    await until(() => first('!!window.spark?.preferences'))
    assert.equal(await first("window.spark.preferences.getItem('spark.fontSize')"), '19')
    assert.equal(await first("window.spark.preferences.getItem('spark.zoom')"), '1.1')
    assert.equal(await first("window.spark.preferences.getItem('spark.theme')"), 'midnight')
    console.log('PASS legacy Chromium localStorage preferences migrate without launching the old application')
  }
  if (process.argv.includes('--keyboard')) {
    const { verifyTerminalKeyboard } = await import('./terminal-keyboard.mjs')
    await verifyTerminalKeyboard(first, until, codexHome)
  }
  if (process.argv.includes('--codex-send')) {
    const { verifyRealCodexSend } = await import('./real-codex-send.mjs')
    const { build } = await import('esbuild')
    const bundled = await build({ entryPoints: ['src/presets/builtin.ts'], bundle: true, write: false, format: 'esm' })
    const { BUILTIN_PACKS } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
    await verifyRealCodexSend(first, until, BUILTIN_PACKS[0].injectText, process.cwd(), codexHome)
  }
  if (process.argv.includes('--codex-scroll')) {
    const { verifyCodexScrolling } = await import('./codex-scroll.mjs')
    await verifyCodexScrolling(first, until, process.cwd(), codexHome)
  }
  if (process.argv.includes('--real-pack-draft')) await verifyRealPackDraft(first)
  if (process.argv.includes('--codex-draft')) await verifyCodexDraft(first)
  if (process.argv.includes('--rendering')) await verifyTextRendering(first)
  if (process.argv.includes('--pack')) await verifyPackSubmit(first)
  if (process.argv.includes('--tabs')) await verifyTabHover(first)
  if (process.argv.includes('--draft')) await verifyDraftOutput(first)
  if (process.argv.includes('--input') || process.argv.includes('--codex')) await verifyInputSwitch(first)
  if (process.argv.includes('--layout')) {
    const { verifyLayoutInteractions } = await import('./layout-interactions.mjs')
    const screenshots = process.argv.includes('--skip-screenshots') ? null : await mkdtemp(join(tmpdir(), 'spark-layout-audit-'))
    await verifyLayoutInteractions(first, until, screenshots)
    if (screenshots) console.log(`Layout audit screenshots: ${screenshots}`)
  }
  const one = await occupy(first, 'first')
  await first("window.spark.preferences.setItem('spark.fontSize', '17'); window.spark.preferences.setItem('spark.zoom', '1.2'); true")
  const firstPids = descendants(app.pid)
  if (process.argv.includes('--rebuild-source')) {
    assert.ok(sourceLaunch, '--rebuild-source requires a source launch')
    await rm(resolve('out/.startup-cache.json'), { force: true })
  }
  await first('window.spark.window.newWindow()')
  const next = await newInstance(instances)
  assert.notEqual(next.pid, app.pid, 'new window reused the original main process')
  await visibleWindow(next.pid)
  console.log('PASS new-window request returns only after initialization and a system-visible window')
  const second = await connect(next.target)
  assert.equal(await second("window.spark.preferences.getItem('spark.fontSize')"), '17')
  await second("window.spark.preferences.setItem('spark.lastPackId', 'cross-window'); true")
  assert.equal(await first("window.spark.preferences.getItem('spark.lastPackId')"), 'cross-window')
  console.log('PASS independent main processes share durable settings without sharing Chromium profiles')
  if (process.argv.includes('--rebuild-source')) {
    const { isBuildCurrent } = await import('../scripts/build-cache.mjs')
    assert.ok(isBuildCurrent(process.cwd()), 'new-window source launcher skipped its stale build')
    console.log('PASS opening a new source window rebuilds stale code while the old window remains usable')
  }
  if (process.argv.includes('--tabs')) await verifyTabHover(second, true)
  const two = await occupy(second, 'second')
  const secondPids = descendants(next.pid)
  const ownedPids = [...new Set([...firstPids, ...secondPids])]
  if (process.argv.includes('--prevent-close')) {
    for (const evaluate of [first, second]) {
      await evaluate("window.addEventListener('beforeunload', event => { event.preventDefault(); event.returnValue = false }); true")
    }
  }
  await first('document.getElementById("win-close").click(); true').catch(() => {})
  await assertReleased(one)
  await until(() => app.exitCode !== null && treeExited(firstPids))
  assert.equal((await exited)[0], 0, `First-window shutdown failed:\n${output.slice(-10000)}`)
  assert.ok(alive(two.parent) && alive(two.child), 'closing one window terminated another window child')
  assert.ok(alive(next.pid), 'closing one main process terminated another window')
  console.log('PASS first main process and its descendants exit while the detached second window remains active')
  await second('document.getElementById("win-close").click(); true').catch(() => {})
  await assertReleased(two)
  await until(() => treeExited(ownedPids))
  console.log('PASS all recorded Electron, ConPTY, shell and application descendants exit with the last window')
  console.log('PASS packaged EXE last-window close waits for process-tree cleanup before exiting')
  const lifecycle = await lifecycleEvents()
  for (const pid of instances) {
    assert.ok(lifecycle.some((event) => event.pid === pid && event.phase === 'cleanup-completed'), 'shutdown skipped its cleanup barrier')
    assert.ok(lifecycle.some((event) => event.pid === pid && event.phase === 'exited'), 'main process did not record its final quit')
  }
  if (process.argv.includes('--prevent-close')) console.log('PASS renderer beforeunload cannot leave an invisible application or prevent terminal cleanup')
  const reopen = spawn(executable, [...(sourceLaunch || silentLaunch ? [process.cwd() + '\\'] : []), '--remote-debugging-port=0'], { env, windowsHide: true, stdio: 'ignore' })
  const reopenedExit = once(reopen, 'exit')
  const reopened = await newInstance(instances)
  await visibleWindow(reopened.pid)
  const third = await connect(reopened.target)
  await until(() => third('!!window.spark?.preferences'))
  assert.equal(await third("window.spark.preferences.getItem('spark.fontSize')"), '17')
  assert.equal(await third("window.spark.preferences.getItem('spark.lastPackId')"), 'cross-window')
  const reopenedPids = descendants(reopened.pid)
  await third('document.getElementById("win-close").click(); true').catch(() => {})
  assert.equal((await reopenedExit)[0], 0)
  await until(() => treeExited(reopenedPids))
  console.log('PASS a fresh external launch restores shared preferences after all previous main processes exit')
  const monitor = await createStartupMonitor()
  const plain = spawn(executable, sourceLaunch || silentLaunch ? [process.cwd() + '\\'] : [], {
    env: { ...env, ...monitor.env }, windowsHide: false, stdio: 'ignore'
  })
  const plainExit = once(plain, 'exit')
  instances.add(plain.pid)
  try {
    descendants(plain.pid)
    await monitor.wait(plain)
    await visibleWindow(plain.pid)
    const plainPids = descendants(plain.pid)
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${plain.pid}).CloseMainWindow() | Out-Null`], { windowsHide: true, timeout: 5000 })
    await until(() => plain.exitCode !== null)
    assert.equal((await plainExit)[0], 0)
    await until(() => treeExited(plainPids))
    console.log('PASS ordinary launch without a debugger displays its window and closes its entire process tree')
  } finally {
    await stopFailedStartup(plain)
    await monitor.dispose()
  }
  }
} catch (error) {
  console.error(output.slice(-20000))
  throw error
} finally {
  stalledServer?.close()
  for (const socket of clients) socket.close()
  const ownedPids = [...new Set([...instances].filter(pid => processStarts.has(pid) && !treeExited([pid])).flatMap(descendants).concat(resources.flatMap((item) => [item.parent, item.child]))) ]
  for (const pid of [...new Set([app.pid, ...ownedPids])].filter(pid => alive(pid) && !treeExited([pid]))) {
    try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }) } catch { /* Already exited. */ }
  }
  await exited
  await until(() => treeExited(ownedPids))
  try { await codexHome.assertUserConfigUnchanged() }
  finally { await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  assert.equal(existsSync(codexHome.home), false, 'Temporary Codex state was not removed')
}
