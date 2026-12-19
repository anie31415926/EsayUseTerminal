import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import console from 'node:console'
import process from 'node:process'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { setTimeout, clearTimeout } from 'node:timers'
import { build } from 'esbuild'
import electron from 'electron'
import sharp from 'sharp'
import koffi from 'koffi'

const root = await mkdtemp(join(tmpdir(), 'spark-manager-e2e-'))
const screenshots = resolve('out/manager-verification')
await mkdir(screenshots, { recursive: true })
const cwd = join(root, "项目 中文's workspace")
await mkdir(cwd)
const packResults = join(root, 'pack-results')
await mkdir(packResults)
await writeFile(join(root, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "${resolve('tests/fixtures/manager-composer.mjs')}"\r\n`)
const env = { ...process.env, SPARK_USER_DATA: root }
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH'
env[pathKey] = `${root};${env[pathKey] || ''}`
env.SPARK_MANAGER_TEST_RESULTS = packResults
for (const key of ['ELECTRON_RUN_AS_NODE', 'SPARK_AUTO_PACK', 'SPARK_MANAGER_ONLY', 'SPARK_INSTANCE_CONFIG', 'ELECTRON_RENDERER_URL']) delete env[key]
const app = spawn(electron, [process.cwd(), '--manager', '--remote-debugging-port=0'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
let output = ''
app.stdout.on('data', (chunk) => { output += chunk }); app.stderr.on('data', (chunk) => { output += chunk })
const clients = []
const knownPids = new Set([app.pid])
const compiled = await build({ entryPoints: ['electron/InstancePeer.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
const { InstancePeer } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
const peer = new InstancePeer(root, true, () => ({}), async () => ({}))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(check, label = 'condition', timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await delay(50) }
  throw new Error(`Timed out: ${label}\n${output}`)
}
async function connect(pid) {
  const target = await until(async () => {
    try {
      const dirs = await readdir(join(root, 'window-runtimes'))
      const directory = dirs.find((d) => d.startsWith(`${pid}-`))
      if (!directory) return false
      const [port] = (await readFile(join(root, 'window-runtimes', directory, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
      const targets = await (await globalThis.fetch(`http://127.0.0.1:${port}/json/list`)).json()
      return targets.find((target) => target.type === 'page' && target.url.includes('index.html'))
    } catch { return false }
  }, `debug endpoint for ${pid}`)
  const socket = new globalThis.WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open'); clients.push(socket)
  let sequence = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const response = JSON.parse(event.data)
    const request = pending.get(response.id)
    if (!request) return
    pending.delete(response.id); clearTimeout(request.timer)
    if (response.error) request.reject(new Error(response.error.message)); else request.resolve(response.result)
  })
  socket.addEventListener('close', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Window closed: ' + request.method)) }
    pending.clear()
  })
  const command = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)) }, 30000)
    pending.set(id, { resolve, reject, timer, method }); socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  evaluate.command = command
  return evaluate
}
async function click(evaluate, label) { await evaluate(`document.querySelector('button[aria-label=${JSON.stringify(label)}]').click(); true`) }
async function set(evaluate, selector, value) { await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`) }
async function shot(evaluate, name, width, height = 800) {
  await evaluate.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await delay(180)
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth && document.querySelector(".instance-manager").scrollWidth <= innerWidth'), `horizontal overflow at ${width}`)
  assert.ok(await evaluate('[...document.querySelectorAll(".mgr-instance")].every(card => card.querySelector(".mgr-instance-footer").getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom + 1)'), `clipped instance footer at ${width}`)
  const screenshot = await evaluate.command('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(screenshots, `${name}.png`), Buffer.from(screenshot.data, 'base64'))
}
try {
  const manager = await connect(app.pid)
  await until(() => manager('!!document.querySelector(".instance-manager")'), 'manager UI')
  assert.deepEqual(await peer.list(), [])
  assert.equal(await manager('window.spark.listSessions().then(s => s.length)'), 0, 'manager spawned an unwanted terminal')
  await shot(manager, 'manager-empty', 1280)
  await click(manager, '管理常用目录和默认配置')
  await click(manager, '添加常用目录')
  await set(manager, 'input[aria-label="常用目录名称"]', '主项目')
  await click(manager, '保存启动设置')
  assert.match(await manager('document.querySelector(".mgr-settings-dialog .mgr-form-error").textContent'), /填写/)
  await set(manager, 'input[aria-label="常用目录路径"]', cwd)
  await click(manager, '添加常用目录')
  await set(manager, '.mgr-directory-row:last-child input[aria-label="常用目录名称"]', '重复项目')
  await set(manager, '.mgr-directory-row:last-child input[aria-label="常用目录路径"]', cwd.toUpperCase() + '\\')
  await click(manager, '保存启动设置')
  assert.match(await manager('document.querySelector(".mgr-settings-dialog .mgr-form-error").textContent'), /重复/)
  await manager(`document.querySelector('.mgr-directory-row:last-child button[aria-label="移除此常用目录"]').click(); true`)
  await set(manager, 'select[aria-label="默认工作目录：常用目录"]', cwd)
  await set(manager, 'input[aria-label="默认实例分组"]', '回归测试')
  await set(manager, 'input[aria-label="批量实例名称前缀"]', '项目终端')
  await set(manager, 'input[aria-label="快速生成实例数量"]', '2')
  await click(manager, '关闭对话框')
  assert.ok(await manager('document.querySelector(".mgr-settings-dialog").open'), 'closing silently discarded unsaved settings')
  await shot(manager, 'manager-launch-settings', 1280, 900)
  await shot(manager, 'manager-launch-settings-narrow', 640, 900)
  assert.ok(await manager('document.querySelector(".mgr-settings-dialog").scrollWidth <= document.querySelector(".mgr-settings-dialog").clientWidth'), 'settings overflow on narrow windows')
  await manager.command('Emulation.clearDeviceMetricsOverride')
  await click(manager, '保存启动设置')
  let settings = JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")'))
  assert.equal(settings.directories.length, 1); assert.equal(settings.defaults.cwd, cwd)
  assert.equal(settings.defaults.count, 2); assert.equal(settings.defaults.namePrefix, '项目终端')
  await manager('location.reload(); true')
  await until(() => manager('!!document.querySelector(".instance-manager")'), 'manager settings reload')
  await click(manager, '管理常用目录和默认配置')
  assert.equal(await manager(`document.querySelector('input[aria-label="常用目录路径"]').value`), cwd)
  await set(manager, 'input[aria-label="常用目录名称"]', '主项目（常用）')
  await click(manager, '保存启动设置')
  settings = JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")'))
  assert.equal(settings.directories[0].name, '主项目（常用）')
  await click(manager, '批量打开实例')
  assert.equal(await manager('document.querySelector(".mgr-launch-details").open'), false, 'simple batch unnecessarily expands individual rows')
  assert.equal(await manager(`document.querySelector('input[aria-label="默认工作目录"]').value`), cwd)
  assert.equal(await manager(`document.querySelector('select[aria-label="默认工作目录：常用目录"]').value`), cwd)
  await set(manager, 'input[aria-label="快速生成实例数量"]', '13')
  await click(manager, '启动所有配置的实例')
  assert.equal((await peer.list()).length, 0)
  await set(manager, 'input[aria-label="快速生成实例数量"]', '3')
  assert.match(await manager(`document.querySelector('button[aria-label="启动所有配置的实例"]').textContent`), /3/)
  await set(manager, 'input[aria-label="快速生成实例数量"]', '2')
  await set(manager, 'input[aria-label="启动组合名称"]', '双终端验证')
  await click(manager, '保存当前启动组合')
  await shot(manager, 'manager-launch', 1280)
  await shot(manager, 'manager-launch-narrow', 640, 900)
  assert.ok(await manager('document.querySelector(".mgr-launch-dialog").scrollWidth <= document.querySelector(".mgr-launch-dialog").clientWidth'), 'batch creation overflows on narrow windows')
  await manager.command('Emulation.clearDeviceMetricsOverride')
  await click(manager, '启动所有配置的实例')
  const instances = await until(async () => { const list = await peer.list(); return list.length === 2 && list.every((s) => s.activeSessionId && s.preview.includes('>')) ? list : false }, 'two shell instances', 45000)
  for (const s of instances) { knownPids.add(s.pid); assert.equal(s.cwd, cwd); assert.equal(s.group, '回归测试'); assert.match(s.name, /^项目终端 [12]$/) }
  const one = await connect(instances[0].pid); const two = await connect(instances[1].pid)
  assert.notEqual(instances[0].pid, instances[1].pid)
  await until(() => manager('document.querySelectorAll(".mgr-instance").length === 2'), 'instance cards')
  await until(() => manager('document.querySelector(".mgr-selection").textContent.includes("已选 2")'), 'new instances auto-selected')
  await until(() => manager('document.body.classList.contains("workspace-open")'), 'batch enters workspace without a manual click')
  await until(async () => {
    const [a, b] = (await peer.list()).map(s => s.dock)
    const y = await manager('window.screenY')
    return a?.attached && b?.attached && a.visible && b.visible && a.left === b.left && a.top >= y && b.top - a.bottom >= 0 && b.top - a.bottom < 30
  }, 'workspace tiles existing terminals below its toolbar')
  // CDP can report document.hasFocus() for multiple windows. Check the manager's
  // shared Win32 input queue, without taking the desktop foreground from the user.
  const user = koffi.load('user32.dll')
  const visible = user.func('IsWindowVisible', 'int', ['uintptr_t'])
  const post = user.func('PostMessageW', 'int', ['uintptr_t', 'uint32', 'uintptr_t', 'intptr_t'])
  const gui = koffi.struct({
    size: 'uint32', flags: 'uint32', active: 'uintptr_t', focus: 'uintptr_t',
    rest: koffi.array('uintptr_t', 4), caret: koffi.array('int', 4)
  })
  const info = user.func('GetGUIThreadInfo', 'int', ['uint32', koffi.inout(koffi.pointer(gui))])
  const owner = user.func('GetWindowThreadProcessId', 'uint32', ['uintptr_t', koffi.out(koffi.pointer('uint32'))])
  const enumProc = koffi.proto('int __stdcall EnumProc(uintptr_t hwnd, intptr_t data)')
  const enumerate = user.func('EnumWindows', 'int', [koffi.pointer(enumProc), 'intptr_t'])
  let thread
  enumerate(hwnd => {
    const id = [0]
    const tid = owner(hwnd, id)
    if (id[0] === app.pid && visible(hwnd)) {
      thread = tid
      return 0
    }
    return 1
  }, 0)
  assert.ok(thread)
  function keyboardTarget(pid) {
    const state = { size: koffi.sizeof(gui) }
    if (!info(thread, state)) return false
    const id = [0]
    owner(state.active, id)
    if (id[0] !== pid) return false
    owner(state.focus, id)
    return id[0] === pid && state.focus
  }
  async function focusTile(client, pid) {
    const point = await client(`(() => {
      const r = document.querySelector('.session-host:not([style*="display: none"]) .xterm-screen').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await client.command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
    }
    const target = await until(() => keyboardTarget(pid), 'Windows keyboard focus follows the clicked tile', 3000)
    assert.ok(await client('document.hasFocus() && document.activeElement.matches(".xterm-helper-textarea")'))
    return target
  }
  await focusTile(one, instances[0].pid)
  const target = await focusTile(two, instances[1].pid)
  await until(() => one('!document.hasFocus() && !document.querySelector(".xterm.focus")'), 'first terminal stops blinking', 3000)
  await two.command('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
  await until(() => two('document.querySelector(".composition-view.active")?.textContent === "zhong"'), 'IME preedit in focused terminal', 3000)
  assert.ok(await one('!document.querySelector(".composition-view.active")'))
  await two.command('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  for (const ch of 'qzx') assert.ok(post(target, 0x102, ch.charCodeAt(0), 1)) // WM_CHAR
  await until(async () => (await peer.list()).find(s => s.pid === instances[1].pid)?.preview.includes('qzx'), 'native text reaches second shell', 4000)
  const press = async (key, code, windowsVirtualKeyCode, modifiers) => {
    for (const type of ['rawKeyDown', 'keyUp']) await two.command('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers })
  }
  for (let i = 0; i < 3; i++) await press('Backspace', 'Backspace', 8, 0)
  await press('f', 'KeyF', 70, 2)
  await until(() => two('document.activeElement.matches(".findbar-input")'), 'Ctrl+F opens search in second terminal', 3000)
  await press('Escape', 'Escape', 27, 0)
  console.log('PASS docked keyboard focus, shell input and Ctrl+F')
  const geometry = async () => Promise.all([manager, one, two].map(client => client('({x:screenX,y:screenY,w:outerWidth,h:outerHeight,screen:screen.availLeft})')))
  const initial = await geometry()
  if (initial[0].x < 0) assert.ok(Math.abs(initial[1].x + initial[1].w - initial[0].x - initial[0].w) < 10)
  const capture = async (client, name) => {
    const screenshot = await client.command('Page.captureScreenshot', client === manager ? { format: 'jpeg', quality: 94 } : { format: 'png' })
    await sharp(Buffer.from(screenshot.data, 'base64')).png().toFile(join(screenshots, name + '.png'))
  }
  await capture(manager, 'aurora')
  await capture(one, 'aurora-terminal')
  await capture(two, 'aurora-terminal-2')
  // Chromium captures each HWND separately. Reassemble the preview at its measured positions.
  const background = sharp(join(screenshots, 'aurora.png'))
  const scale = (await background.metadata()).width / initial[0].w
  await background.composite(initial.slice(1).map((bounds, i) => ({
    input: join(screenshots, i ? 'aurora-terminal-2.png' : 'aurora-terminal.png'),
    left: Math.round((bounds.x - initial[0].x) * scale), top: Math.round((bounds.y - initial[0].y) * scale)
  }))).png().toFile(join(screenshots, 'workspace-preview.png'))
  await one('document.getElementById("win-max").click()')
  await until(async () => (await peer.list()).every((s, i) => s.dock?.attached && s.dock.visible === (i === 0)), 'solo terminal')
  await click(manager, '恢复平铺')
  await until(async () => (await peer.list()).every(s => s.dock?.visible), 'return to grid')
  await one('document.getElementById("btn-instance-manager").click()')
  await until(async () => (await peer.list()).every(s => s.dock?.attached && !s.dock.visible), 'management keeps terminals embedded')
  await capture(manager, 'aurora-management')
  await click(manager, '查看工作台')
  await until(async () => (await peer.list()).every(s => s.dock?.visible), 'resume workspace')
  const chooseSkin = value => set(manager, '.ws-skin select', value)
  const pixels = () => manager('document.querySelector(".ws-field").toDataURL("image/jpeg", 0.5)')
  for (const [skin, name, output] of [['tide', 'tide', 'tidal-echo'], ['overclock', 'oc', 'overclock'], ['cyberpunk', 'harbor', 'neon-harbor']]) {
    await chooseSkin(skin)
    for (const client of [one, two]) {
      await until(() => client(`document.documentElement.classList.contains('dock-${skin}')`), skin + ' terminal')
    }
    assert.equal(await manager('JSON.parse(window.spark.preferences.getItem("spark.workspaceSkin")).skin'), skin)
    const still = await pixels()
    await delay(350)
    if (!await manager('matchMedia("(prefers-reduced-motion: reduce)").matches')) {
      assert.ok(still !== await pixels(), skin + ' should animate')
    }
    await click(manager, '动态特效')
    const paused = await pixels()
    await delay(300)
    assert.ok(paused === await pixels(), skin + ' should pause')
    await capture(manager, name)
    await capture(one, name + '-one')
    await capture(two, name + '-two')
    await sharp(join(screenshots, name + '.png')).composite(initial.slice(1).map((bounds, i) => ({
      input: join(screenshots, name + (i ? '-two.png' : '-one.png')),
      left: Math.round((bounds.x - initial[0].x) * scale), top: Math.round((bounds.y - initial[0].y) * scale)
    }))).png().toFile(join(screenshots, output + '.png'))
    await click(manager, '动态特效')
  }
  await chooseSkin('classic')
  await until(() => one('!document.documentElement.matches(".dock-aurora,.dock-cyberpunk,.dock-overclock,.dock-tide")'), 'classic terminal')
  await chooseSkin('aurora')
  await until(() => one('document.documentElement.classList.contains("dock-aurora")'), 'aurora terminal')
  await click(manager, '动态特效')
  await until(() => one('!document.documentElement.classList.contains("dock-motion")'), 'disable motion')
  for (const action of ['上一屏', '下一屏', '重新排列本屏']) {
    await peer.focusManager()
    await click(manager, action)
    await delay(450)
    assert.deepEqual(await geometry(), initial)
    assert.ok((await peer.list()).every(s => s.dock?.attached && s.dock.visible))
  }
  const bothMinimized = async expected => (await peer.list()).filter(s => s.minimized === expected).length === 2
  await click(manager, '最小化工作台和终端')
  await until(() => bothMinimized(true), 'minimize workspace')
  await peer.focusManager()
  await until(() => bothMinimized(false), 'restore workspace together')
  await click(manager, '在工作台批量打开实例')
  await until(() => manager('!!document.querySelector(".mgr-launch-dialog[open]")'), 'open batch dialog in workspace')
  assert.ok((await peer.list()).every(s => s.dock && !s.dock.visible), 'terminals hidden before modal opens')
  assert.equal((await peer.dispatch(instances[0].id, { type: 'focus' })).ok, false)
  assert.ok((await peer.list()).every(s => !s.dock.visible), 'focus cannot raise a terminal over the dialog')
  await click(manager, '关闭对话框')
  await until(async () => (await peer.list()).every(s => s.dock?.visible), 'closing batch dialog restores tiles')
  assert.deepEqual(await geometry(), initial)
  await click(manager, '在工作台批量打开实例')
  await until(() => manager('!!document.querySelector(".mgr-launch-dialog[open]")'), 'reopen batch dialog')
  await set(manager, '.mgr-launch-dialog input[type=number]', '5')
  await click(manager, '启动所有配置的实例')
  const pageVisible = async page => {
    const live = await peer.list()
    return live.length === 7 && live.every((s, i) => s.dock?.attached && s.dock.visible === (Math.floor(i / 6) === page))
  }
  await until(() => pageVisible(0), 'six embedded terminals with seventh hidden', 60000)
  await click(manager, '下一屏')
  await until(() => pageVisible(1), 'seventh terminal remains embedded on next page')
  await click(manager, '管理实例')
  await until(async () => (await peer.list()).every(s => s.dock?.attached && !s.dock.visible), 'management from second page')
  await click(manager, '查看工作台')
  await until(() => pageVisible(1), 'preserve second page')
  await click(manager, '重新排列本屏')
  await delay(300)
  assert.ok(await pageVisible(1))
  await click(manager, '上一屏')
  await until(() => pageVisible(0), 'previous six terminals restored')
  const fullGrid = await peer.list()
  await peer.dispatch(fullGrid[2].id, { type: 'close' })
  await until(() => manager('document.querySelector(".ws-pages").textContent.includes("6 在线")'), 'workspace sees vacancy')
  const unchanged = async () => {
    const live = await peer.list()
    for (const instance of fullGrid.filter((_, i) => i !== 2)) {
      assert.deepEqual(live.find(s => s.id === instance.id)?.dock, instance.dock, 'existing terminals retain slots and pages')
    }
  }
  await unchanged()
  await click(manager, '新建终端')
  const replacement = await until(async () => {
    const live = await peer.list()
    return live.find(s => !fullGrid.some(old => old.id === s.id) && s.dock?.visible)
  }, 'one-click terminal fills vacancy', 30000)
  knownPids.add(replacement.pid)
  assert.deepEqual(replacement.dock, fullGrid[2].dock)
  assert.equal((await peer.list()).length, 7)
  await unchanged()
  console.log('PASS stable workspace slots and one-click replacement across pages')
  for (const s of (await peer.list()).slice(2)) await peer.dispatch(s.id, { type: 'close' })
  await until(async () => (await peer.list()).length === 2, 'close extra native children')
  await until(() => manager('document.querySelectorAll(".mgr-instance").length === 2'), 'refresh after page test')
  assert.ok(await manager('document.body.classList.contains("workspace-open")'))
  await click(manager, '分离所有终端为独立窗口')
  await until(() => manager('!document.body.classList.contains("workspace-open")'), 'exit workspace')
  const original = await until(async () => {
    const live = await peer.list()
    return live.length === 2 && live.every(s => !s.dock) ? live.map(s => s.windowBounds) : false
  }, 'release workspace bounds')
  await click(manager, '全屏工作台')
  await until(async () => (await peer.list())[0].dock?.attached, 'tile again')
  await click(manager, '分离所有终端为独立窗口')
  await until(async () => JSON.stringify((await peer.list()).map(s => s.windowBounds)) === JSON.stringify(original), 'restore original position and size')
  console.log('PASS tile existing terminals and restore the whole workspace from the manager')
  console.log('PASS editable favorite directories and launch defaults survive reload, reject duplicates and launch identical independent instances without generating rows')

  for (const instance of instances) {
    const result = await peer.dispatch(instance.id, { type: 'rename', name: '同名终端', group: instance.group })
    assert.equal(result.ok, true)
  }
  await until(() => one('document.querySelector(".window-instance-name").textContent === "同名终端"'), 'live caption rename')
  await until(() => manager('[...document.querySelectorAll(".mgr-instance-heading h3")].every(el => el.textContent === "同名终端")'), 'duplicate manager names')
  const identity = await one('({label: document.querySelector(".window-instance-id").textContent, color: getComputedStyle(document.getElementById("app")).getPropertyValue("--instance-color").trim(), title: document.title})')
  assert.equal(identity.label, `窗口 #${instances[0].pid}`)
  assert.ok(identity.title.includes(identity.label) && identity.title.includes('同名终端'))
  const cardColor = await manager(`getComputedStyle(document.querySelector('[data-instance-id="${instances[0].id}"]')).getPropertyValue('--instance-color').trim()`)
  assert.equal(identity.color, cardColor, 'manager and window identity colors disagree')
  assert.notEqual(identity.color, await two('getComputedStyle(document.getElementById("app")).getPropertyValue("--instance-color").trim()'), 'sequential windows reused their outline color')
  assert.equal(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${instances[0].pid}).MainWindowTitle`], { encoding: 'utf8', windowsHide: true }).trim(), identity.title, 'taskbar window title lost the instance identity')
  await one('document.getElementById("btn-new-tab").click(); true')
  await until(() => one('document.querySelectorAll(".tab[data-id]").length === 2'), 'second identity target tab')
  const untouchedTab = await one('document.querySelector(".tab.active").dataset.id')
  await one('window.spark.window.minimize()')
  await manager(`document.querySelector('[data-instance-id="${instances[0].id}"] .mgr-locate').click(); true`)
  await until(() => one('!!document.querySelector(".instance-locator:not([hidden])")'), 'visible window identification')
  assert.equal(await one('document.querySelector(".tab.active").dataset.id'), instances[0].activeSessionId, 'locate did not activate the manager-selected tab')
  assert.equal(await one('document.querySelector(".instance-locator-heading").textContent'), `已定位 · 窗口 #${instances[0].pid}`)
  assert.equal(await two('!!document.querySelector(".instance-locator:not([hidden])")'), false, 'locate highlighted another same-name window')
  for (const width of [640, 1280]) {
    await one.command('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false })
    await delay(100)
    assert.ok(await one(`(() => {
      const caption = document.querySelector('.window-instance').getBoundingClientRect();
      const controls = document.querySelector('.window-controls').getBoundingClientRect();
      const locator = document.querySelector('.instance-locator').getBoundingClientRect();
      return caption.right <= controls.left && locator.right <= innerWidth && locator.left >= 0 && document.documentElement.scrollWidth <= innerWidth;
    })()`), `window identity overlaps controls at ${width}`)
    const screenshot = await one.command('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(screenshots, `terminal-identify-${width}.png`), Buffer.from(screenshot.data, 'base64'))
  }
  await one.command('Emulation.clearDeviceMetricsOverride')
  await shot(manager, 'manager-identify', 1440, 900)
  await shot(manager, 'manager-identify-narrow', 640, 900)
  await manager.command('Emulation.clearDeviceMetricsOverride')
  await until(() => one('!document.getElementById("app").classList.contains("is-identifying") && document.querySelector(".instance-locator").hidden'), 'identification auto-dismiss')
  await manager(`document.querySelector('[data-instance-id="${instances[0].id}"] .mgr-locate').click(); true`)
  await until(() => one('document.getElementById("app").classList.contains("is-identifying")'), 'repeated locate')
  await one('document.querySelector(".instance-locator button").click(); true')
  assert.ok(await one('document.querySelector(".instance-locator").hidden'))
  const missingIdentityTarget = await peer.dispatch(instances[0].id, { type: 'focus', sessionId: 'closed-identity-target', identify: true })
  assert.equal(missingIdentityTarget.ok, false)
  assert.ok(await one('document.querySelector(".instance-locator").hidden'), 'a missing tab still highlighted a window')
  await one(`document.querySelector('.tab[data-id="${untouchedTab}"] .tab-close').click(); true`)
  for (const instance of instances) await peer.dispatch(instance.id, { type: 'rename', name: instance.name, group: instance.group })
  await until(() => one(`document.querySelector('.window-instance-name').textContent === ${JSON.stringify(instances[0].name)}`), 'caption restore')
  const stableColor = await one('getComputedStyle(document.getElementById("app")).getPropertyValue("--instance-color").trim()')
  assert.equal(stableColor, identity.color, 'rename changed the window color')
  // Viewport emulation redraws PSReadLine's long prompt. Start a fresh empty
  // test-shell line before the unrelated broadcast/readiness assertions.
  await one(`window.spark.write(${JSON.stringify(instances[0].activeSessionId)}, '\\r'); true`)
  await until(async () => (await peer.list()).find((s) => s.id === instances[0].id)?.preview.trimEnd().endsWith('>'), 'test prompt after viewport emulation')
  console.log('PASS same-name windows share manager/caption/OS identity, retain their outline color and locate exact tabs without sending input')

  await manager('document.querySelector(".mgr-template-name").click(); true')
  assert.equal(await manager('document.querySelector(".mgr-launch-details").open'), true)
  assert.equal(await manager('document.querySelectorAll(".mgr-launch-row").length'), 2)
  await set(manager, 'input[aria-label="启动实例名称"]', '保留单独名称')
  await set(manager, 'input[aria-label="快速生成实例数量"]', '3')
  assert.equal(await manager(`document.querySelector('input[aria-label="启动实例名称"]').value`), '保留单独名称', 'changing count discarded a row override')
  assert.equal(await manager('document.querySelectorAll(".mgr-launch-row").length'), 3)
  await set(manager, 'select[aria-label="启动工作目录：常用目录"]', cwd)
  await click(manager, '复制此启动配置')
  assert.equal(await manager(`document.querySelector('input[aria-label="快速生成实例数量"]').value`), '4')
  await manager(`document.querySelector('.mgr-launch-row:last-child button[aria-label="移除此启动配置"]').click(); true`)
  await set(manager, 'input[aria-label="默认实例分组"]', '统一调整')
  assert.ok(await manager(`[...document.querySelectorAll('input[aria-label="启动实例分组"]')].every(el => el.value === '统一调整')`))
  await click(manager, '关闭对话框')
  assert.equal(JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")')).defaults.group, '回归测试', 'temporary launch changes silently modified defaults')
  console.log('PASS existing launch combinations retain individual overrides, count changes preserve rows and shared fields apply across the batch')

  await click(manager, '清空选择')
  await set(manager, 'select[aria-label="发送范围"]', 'all')
  const command = "Write-Output ('BROADCAST_'+'SUCCESS')"
  await set(manager, 'textarea[aria-label="要发送到终端的内容"]', command)
  await click(manager, '发送到目标终端')
  try { await until(() => manager('document.querySelectorAll(".mgr-history-item.success").length === 2'), 'broadcast results') }
  catch (error) {
    console.error('Broadcast outcomes:', await manager('document.querySelector(".mgr-history").textContent'))
    console.error('Broadcast instances:', JSON.stringify(await peer.list()))
    throw error
  }
  await until(async () => (await peer.list()).every((s) => s.preview.includes('BROADCAST_SUCCESS')), 'real shell broadcast output')
  console.log('PASS one click broadcasts through real PTYs and reports separate successful outcomes')
  await set(manager, 'select[aria-label="发送范围"]', 'selected')
  await manager('document.querySelector(".mgr-selectbar input").checked = true; document.querySelector(".mgr-selectbar input").dispatchEvent(new Event("change")); true')

  const pinned = instances[0].activeSessionId
  await one('document.getElementById("btn-new-tab").click(); true')
  await until(() => one('document.querySelectorAll(".tab[data-id]").length === 2'), 'new active tab')
  const next = await one('document.querySelector(".tab.active").dataset.id')
  const direct = await peer.dispatch(instances[0].id, { type: 'send', sessionId: pinned, text: "Write-Output ('PINNED_'+'TARGET')", submit: true })
  assert.equal(direct.ok, true)
  assert.equal(await one('document.querySelector(".tab.active").dataset.id'), next, 'remote action stole the current tab')
  await peer.dispatch(instances[0].id, { type: 'focus', sessionId: pinned })
  await until(async () => (await peer.list()).find((s) => s.id === instances[0].id)?.preview.includes('PINNED_TARGET'), 'pinned session output')
  console.log('PASS remote sending pins the original terminal and does not activate or write into a newly selected tab')

  await set(manager, 'textarea[aria-label="要发送到终端的内容"]', "Write-Output ('PACK_'+'SUCCESS')")
  await set(manager, 'input[aria-label="自定义内容包名称"]', '验证内容包')
  await click(manager, '将文本保存为内容包')
  await click(manager, '发送内容包')
  await click(manager, '发送到目标终端')
  await until(async () => (await peer.list()).every((s) => s.preview.includes('PACK_SUCCESS')), 'custom pack output')
  const saved = JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")'))
  assert.equal(saved.packs.length, 1); assert.equal(saved.templates.length, 1)
  await until(() => one('!!document.querySelector("#pack-select option[value=\\"' + saved.packs[0].id + '\\"]")'), 'shared pack in an already open terminal')
  await shot(manager, 'manager-ready', 1440, 900)
  await manager.command('Emulation.clearDeviceMetricsOverride')
  console.log('PASS custom content packs broadcast to multiple existing terminals and persist with launch combinations')

  await click(manager, '批量打开实例')
  await set(manager, 'select[aria-label="默认初始化内容包"]', saved.packs[0].id)
  await click(manager, '保存为实例默认配置')
  await click(manager, '关闭对话框')
  await click(manager, '管理内容包')
  await click(manager, '选择内容包 验证内容包')
  await click(manager, '删除内容包')
  assert.match(await manager('document.querySelector(".mgr-pack-form .mgr-form-error").textContent'), /默认配置正在使用/)
  await click(manager, '关闭对话框')
  await click(manager, '批量打开实例')
  await set(manager, 'select[aria-label="默认初始化内容包"]', '')
  await click(manager, '保存为实例默认配置')
  await click(manager, '关闭对话框')
  console.log('PASS packs referenced only by default configuration cannot be accidentally deleted')

  const initializationText = '初始化契约 中文 😀 "quoted" $value\n\n遵守项目约定，读取仓库说明。\n'.repeat(1000)
  await click(manager, '管理内容包')
  await click(manager, '新建内容包')
  await set(manager, 'input[aria-label="内容包名称"]', '项目初始化')
  await set(manager, 'input[aria-label="内容包说明"]', '创建实例时自动启动并发送')
  await set(manager, 'textarea[aria-label="初始化内容"]', initializationText)
  await click(manager, '关闭对话框')
  assert.ok(await manager('document.querySelector(".mgr-pack-dialog").open'), 'closing silently discarded an unsaved pack')
  assert.match(await manager('document.querySelector(".mgr-pack-form .mgr-form-error").textContent'), /尚未保存/)
  await click(manager, '保存内容包')
  let library = JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")'))
  const customId = library.packs.find((pack) => pack.name === '项目初始化').id
  assert.equal(library.packs.find((pack) => pack.id === customId).injectText, initializationText)
  assert.ok(library.packs.find((pack) => pack.id === customId).launchCommand.startsWith('codex --no-alt-screen'))
  await shot(manager, 'manager-pack-editor', 1280, 900)
  await shot(manager, 'manager-pack-editor-narrow', 640, 900)
  assert.ok(await manager('document.querySelector(".mgr-pack-dialog").scrollWidth <= document.querySelector(".mgr-pack-dialog").clientWidth'), 'pack editor overflows on a narrow window')
  await manager.command('Emulation.clearDeviceMetricsOverride')
  await set(manager, 'input[aria-label="内容包说明"]', '保存后可继续编辑')
  await click(manager, '保存内容包')
  await click(manager, '关闭对话框')
  await until(() => one(`!!document.querySelector('#pack-select option[value="${customId}"]')`), 'custom initialization pack shared live')
  assert.equal(await one(`document.querySelectorAll('#pack-select option[value="${customId}"]').length`), 1)
  console.log('PASS dedicated content-pack editing preserves long Unicode text, guards unsaved changes and updates open terminal menus')

  await click(manager, '批量打开实例')
  await set(manager, 'input[aria-label="快速生成实例数量"]', '1')
  await set(manager, 'input[aria-label="默认实例分组"]', '自定义初始化')
  await set(manager, 'select[aria-label="默认初始化内容包"]', customId)
  await click(manager, '保存为实例默认配置')
  assert.equal(JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")')).defaults.packId, customId)
  await click(manager, '按数量生成配置')
  await set(manager, 'input[aria-label="启动实例名称"]', '自定义初始化实例')
  await set(manager, 'input[aria-label="启动工作目录"]', cwd)
  await set(manager, 'input[aria-label="启动实例分组"]', '自定义初始化')
  await set(manager, 'select[aria-label="启动内容包"]', customId)
  await set(manager, 'input[aria-label="启动组合名称"]', '自定义初始化组合')
  await click(manager, '保存当前启动组合')
  await click(manager, '启动所有配置的实例')
  const initialized = await until(async () => {
    const instance = (await peer.list()).find((s) => s.group === '自定义初始化')
    if (instance) knownPids.add(instance.pid)
    return instance?.initialization?.state === 'success' ? instance : false
  }, 'custom initialization success', 45000)
  assert.equal(initialized.initialization.packName, '项目初始化')
  await until(() => manager('document.body.classList.contains("workspace-open")'), 'batch joins existing terminals in workspace')
  await click(manager, '分离所有终端为独立窗口')
  const initializedTerminal = await connect(initialized.pid)
  assert.equal(await initializedTerminal('document.querySelectorAll(".tab[data-id]").length'), 1)
  const customSubmission = await until(async () => {
    for (const filename of await readdir(packResults)) {
      const result = JSON.parse(await readFile(join(packResults, filename), 'utf8'))
      if (result.text === initializationText) return { filename, result }
    }
    return false
  }, 'exact initialization submission')
  assert.equal(customSubmission.result.submissions, 1)
  await until(() => manager(`document.querySelector('.mgr-instance[data-instance-id="${initialized.id}"] .mgr-state')?.textContent.includes('初始化完成')`), 'manager initialization status')
  await initializedTerminal('location.reload(); true')
  await until(() => initializedTerminal('document.querySelectorAll(".tab[data-id]").length === 1'), 'reload restores initialized session')
  await delay(800)
  assert.equal(JSON.parse(await readFile(join(packResults, customSubmission.filename), 'utf8')).submissions, 1, 'reload repeated initialization')
  library = JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")'))
  assert.equal(library.templates.find((template) => template.name === '自定义初始化组合').rows[0].packId, customId)
  await click(manager, '管理内容包')
  await click(manager, `选择内容包 项目初始化`)
  await click(manager, '删除内容包')
  assert.match(await manager('document.querySelector(".mgr-pack-form .mgr-form-error").textContent'), /正在使用/)
  await click(manager, '关闭对话框')
  await peer.dispatch(initialized.id, { type: 'close' })
  await until(async () => (await peer.list()).length === 2, 'custom initialization cleanup')
  await until(() => manager('document.querySelectorAll(".mgr-instance").length === 2'), 'manager removes closed initialization instance')
  await rm(join(packResults, customSubmission.filename))
  await click(manager, '批量打开实例')
  assert.equal(await manager(`document.querySelector('select[aria-label="默认初始化内容包"]').value`), customId)
  assert.equal(await manager(`document.querySelector('input[aria-label="快速生成实例数量"]').value`), '1')
  await click(manager, '关闭对话框')
  const missing = await manager(`window.spark.instances.launch([{ name: 'missing-pack', group: '', cwd: '', packId: 'deleted-pack' }])`)
  assert.equal(missing[0].ok, false); assert.match(missing[0].message, /不存在/)
  assert.equal((await peer.list()).length, 2)
  console.log('PASS saved launch combinations initialize custom Codex packs exactly once, report completion and reject missing pack references')
  await set(manager, 'select[aria-label="批量发送的内容包"]', saved.packs[0].id)

  // A closed target must not fall back to another live tab in that window.
  await one(`document.querySelector('.tab[data-id="${pinned}"] .tab-close').click(); true`)
  await until(() => one('document.querySelectorAll(".tab[data-id]").length === 1'), 'closed pinned tab')
  const result = await peer.dispatch(instances[0].id, { type: 'send', sessionId: pinned, text: 'SHOULD_NOT_SEND', submit: true })
  assert.equal(result.ok, false); assert.match(result.message, /关闭|退出/)
  await click(manager, '发送到目标终端')
  try { await until(() => manager('document.querySelectorAll(".mgr-history-item.failed").length === 1 && document.querySelectorAll(".mgr-history-item.success").length === 1'), 'partial failure display') }
  catch (error) { console.log(await manager('JSON.stringify({ notice: document.querySelector(".mgr-notice").textContent, history: document.querySelector(".mgr-history").textContent, selection: document.querySelector(".mgr-selection").textContent, pack: document.querySelector("select[aria-label=\\"批量发送的内容包\\"]").value })')); throw error }
  await shot(manager, 'manager-desktop', 1440, 900)
  await shot(manager, 'manager-compact', 800)
  await shot(manager, 'manager-narrow', 640)
  await manager.command('Emulation.clearDeviceMetricsOverride')
  console.log('PASS a missing target fails without fallback and partial success remains visible at desktop and narrow widths')

  await two(`window.retryOutput = ''; window.offRetry = window.spark.onData(${JSON.stringify(instances[1].activeSessionId)}, data => { window.retryOutput += data }); true`)
  await click(manager, '仅重试上次失败的目标')
  await until(() => manager('document.querySelectorAll(".mgr-history-item").length === 1 && document.querySelectorAll(".mgr-history-item.failed").length === 1'), 'failed-only retry')
  await delay(300)
  assert.equal(await two('window.retryOutput.includes("PACK_")'), false)
  await two('window.offRetry(); true')
  console.log('PASS failed-only retry never resends to a previously successful terminal')

  const waiting = peer.dispatch(instances[1].id, { type: 'pack', sessionId: instances[1].activeSessionId, pack: { id: 'wait-test', name: '等待取消验证', launchCommand: 'Write-Output waiting', injectText: 'NEVER_SEND', inputReadyPattern: '^THIS_WILL_NEVER_MATCH$', readyTimeoutMs: 10000 } })
  await until(async () => (await peer.list()).find((s) => s.id === instances[1].id)?.busy, 'busy state')
  assert.equal((await peer.dispatch(instances[1].id, { type: 'cancel' })).ok, true)
  assert.equal((await waiting).ok, false)
  await until(async () => !(await peer.list()).find((s) => s.id === instances[1].id)?.busy, 'released cancellation')
  console.log('PASS cancellation releases an in-progress pack without sending its payload')

  const invalid = await manager(`window.spark.instances.launch([{ name: 'invalid', group: '', cwd: ${JSON.stringify(join(cwd, 'missing'))} }])`)
  assert.equal(invalid[0].ok, false)
  assert.equal((await peer.list()).length, 2)
  console.log('PASS invalid bulk-launch directories fail explicitly instead of starting in a different directory')

  await click(manager, '管理内容包')
  await click(manager, '新建内容包')
  await set(manager, 'input[aria-label="内容包名称"]', '仅填入初始化')
  await set(manager, 'textarea[aria-label="初始化内容"]', '保留为未提交草稿 中文')
  await manager('document.querySelector("input[aria-label=\\"内容包自动提交\\"]").checked = false; document.querySelector("input[aria-label=\\"内容包自动提交\\"]").dispatchEvent(new Event("input", { bubbles: true })); true')
  await click(manager, '保存内容包')
  await click(manager, '新建内容包')
  await set(manager, 'input[aria-label="内容包名称"]', '失败初始化验证')
  await set(manager, 'select[aria-label="内容包启动方式"]', 'text')
  await set(manager, 'textarea[aria-label="初始化内容"]', 'NEVER_EXECUTE_LINE_ONE\nNEVER_EXECUTE_LINE_TWO')
  await click(manager, '保存内容包')
  await click(manager, '关闭对话框')
  library = JSON.parse(await manager('window.spark.preferences.getItem("spark.manager")'))
  const edgeRows = [
    { name: '未提交初始化', group: '初始化边界', cwd, packId: library.packs.find((p) => p.name === '仅填入初始化').id },
    { name: '初始化失败', group: '初始化边界', cwd, packId: library.packs.find((p) => p.name === '失败初始化验证').id }
  ]
  assert.ok((await manager(`window.spark.instances.launch(${JSON.stringify(edgeRows)})`)).every((result) => result.ok))
  const edgeInstances = await until(async () => {
    const list = (await peer.list()).filter((s) => s.group === '初始化边界')
    for (const instance of list) knownPids.add(instance.pid)
    return list.length === 2 && list.every((s) => s.initialization?.state && s.initialization.state !== 'running') ? list : false
  }, 'initialization edge states', 45000)
  const unsent = edgeInstances.find((s) => s.name === '未提交初始化')
  assert.equal(unsent.initialization.state, 'success'); assert.match(unsent.initialization.message, /未自动提交/)
  const failedInitialization = edgeInstances.find((s) => s.name === '初始化失败')
  assert.equal(failedInitialization.initialization.state, 'failed'); assert.match(failedInitialization.initialization.message, /未启用整段粘贴/)
  assert.ok(!failedInitialization.preview.includes('NEVER_EXECUTE'))
  const unsubmittedFile = await until(async () => {
    for (const filename of (await readdir(packResults)).filter((file) => file.endsWith('.txt'))) {
      if (await readFile(join(packResults, filename), 'utf8') === '保留为未提交草稿 中文') return filename
    }
    return false
  }, 'saved but unsubmitted initialization draft')
  assert.ok(!(await readdir(packResults)).includes(unsubmittedFile.slice(0, -4)), 'auto-submit=false still submitted the draft')
  await until(() => manager(`document.querySelector('.mgr-instance[data-instance-id="${failedInitialization.id}"] .mgr-state.failed')?.textContent.includes('未启用整段粘贴')`), 'initialization error in manager')
  for (const instance of edgeInstances) await peer.dispatch(instance.id, { type: 'close' })
  await until(async () => (await peer.list()).length === 2, 'initialization edge cleanup')
  console.log('PASS auto-submit=false preserves the initialization draft and initialization failures report the reason without executing multiline shell text')

  await click(manager, '批量打开实例')
  await set(manager, 'input[aria-label="快速生成实例数量"]', '2')
  await set(manager, 'input[aria-label="批量实例名称前缀"]', 'Codex')
  await set(manager, 'input[aria-label="默认实例分组"]', '内容包')
  await set(manager, 'select[aria-label="默认初始化内容包"]', 'codex-a1-full-access')
  assert.equal(await manager('document.querySelectorAll(".mgr-launch-row").length'), 0)
  await click(manager, '启动所有配置的实例')
  const nativeInstances = await until(async () => {
    const list = (await peer.list()).filter((s) => s.group === '内容包')
    for (const instance of list) knownPids.add(instance.pid)
    return list.length === 2 && list.every((s) => s.activeSessionId) ? list : false
  }, 'bulk content-pack instances')
  await until(() => manager('document.body.classList.contains("workspace-open")'), 'pack batch opens workspace')
  await click(manager, '分离所有终端为独立窗口')
  const readResults = async () => {
    const names = (await readdir(packResults)).filter((name) => name.endsWith('.json'))
    return Promise.all(names.map(async (name) => JSON.parse(await readFile(join(packResults, name), 'utf8'))))
  }
  await until(async () => { const results = await readResults(); return results.length === 2 && results.every((r) => r.submissions === 1 && r.text.includes('启动前先读取并遵守以下仓记契约')) }, 'native startup content packs', 30000)
  await until(async () => (await peer.list()).filter((s) => s.group === '内容包').every((s) => s.initialization?.state === 'success' && !s.busy), 'native startup acknowledgement')
  const completeText = '多实例完整草稿 中文 😀 "quoted" $value\n'.repeat(100)
  const nativeResults = await Promise.all(nativeInstances.map((instance) => peer.dispatch(instance.id, { type: 'send', sessionId: instance.activeSessionId, text: completeText, submit: true })))
  if (!nativeResults.every((r) => r.ok)) {
    console.log('Native instance state:', JSON.stringify((await peer.list()).filter((s) => s.group === '内容包')))
  }
  assert.ok(nativeResults.every((r) => r.ok), JSON.stringify(nativeResults))
  await until(async () => (await readResults()).every((r) => r.submissions === 2 && r.text === completeText), 'complete native draft broadcast', 30000)
  for (const instance of nativeInstances) await peer.dispatch(instance.id, { type: 'close' })
  await until(async () => (await peer.list()).length === 2, 'native fixture cleanup')
  console.log('PASS bulk content-pack startup and long multiline Unicode broadcasts preserve complete native drafts in two independent Codex-like composers')

  await manager('window.spark.window.close(); true')
  await until(() => !alive(app.pid), 'manager shutdown')
  assert.equal((await peer.list()).length, 2)
  const unaffected = await peer.dispatch(instances[1].id, { type: 'send', sessionId: instances[1].activeSessionId, text: "Write-Output ('INDEPENDENT_'+'ALIVE')", submit: true })
  assert.equal(unaffected.ok, true, unaffected.message)
  await two('window.spark.window.close(); true')
  await until(async () => (await peer.list()).length === 1, 'single instance close')
  assert.equal((await peer.list())[0].id, instances[0].id)
  console.log('PASS closing the manager does not terminate terminals and closing one instance leaves its peer alive')
  console.log(`Screenshots: ${screenshots}`)
} finally {
  for (const instance of await peer.list()) { knownPids.add(instance.pid); try { await peer.dispatch(instance.id, { type: 'close' }) } catch { /* Best-effort test cleanup. */ } }
  if (alive(app.pid)) { try { const manager = await connect(app.pid); await manager('window.spark.window.close(); true') } catch { /* Already closing. */ } }
  for (const socket of clients) socket.close()
  await delay(2500)
  for (const pid of knownPids) {
    if (!alive(pid)) continue
    if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* Already exited. */ } }
    else { try { process.kill(pid, 'SIGKILL') } catch { /* Already exited. */ } }
  }
  await peer.stop(); await delay(200)
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
