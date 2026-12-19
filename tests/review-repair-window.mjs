import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import process from 'node:process'
import console from 'node:console'
import { Buffer } from 'node:buffer'
import { build } from 'esbuild'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'

async function module(path) {
  const r = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' })
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`)
}
const root = await mkdtemp(join(tmpdir(), 'spark-repair-window-'))
assert.ok(resolve(root).startsWith(resolve(tmpdir()) + '\\'))
const cwd = join(root, "工作目录's test"); await mkdir(join(cwd, '.workflow'), { recursive: true })
const run = join(root, 'run'); await mkdir(run)
const taskFile = join(run, 'task.json')
await writeFile(join(run, 'cancel'), 'pre-cancelled transport test')
await writeFile(taskFile, JSON.stringify({ authorization: { cwd }, snapshot: {}, gate: {}, directory: run }))
const { InstancePeer } = await module('electron/InstancePeer.ts')
const { launchRepairInstance } = await module('electron/repairLauncher.ts')
const peer = new InstancePeer(root, true, () => ({}), async () => ({}))
const started = []
try {
  const id = await launchRepairInstance(taskFile, cwd, '12345', peer, async (instance) => {
    const env = { ...process.env, SPARK_USER_DATA: root, SPARK_INSTANCE_CONFIG: JSON.stringify(instance) }
    for (const key of ['SPARK_MANAGER_ONLY', 'SPARK_AUTO_PACK', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[key]
    const child = spawn(process.execPath, ['scripts/launch.mjs', '--silent'], { cwd: process.cwd(), env, windowsHide: true, stdio: 'ignore' })
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    assert.equal(code, 0)
  }, electron, resolve('out/main/review-repair-worker.cjs'))
  const instance = (await peer.list()).find((s) => s.id === id); started.push(id)
  assert.equal(instance.group, 'A1 自动化'); assert.equal(instance.cwd, cwd)
  assert.match(instance.name, /^A1 Review 回修 #12345 /)
  let receipt
  for (let i = 0; i < 100; i++) { try { receipt = JSON.parse(await readFile(join(run, 'receipt.json'), 'utf8')); if (receipt.state === 'cancelled') break } catch { /* Await the real worker receipt. */ } await delay(100) }
  assert.equal(receipt?.state, 'cancelled', 'real terminal did not run the cancellable worker')
  console.log('PASS exact new Spark instance -> PowerShell launch -> Node worker -> cancellation receipt; no network/model/P4 actions')
} finally {
  for (const id of started) { try { await peer.dispatch(id, { type: 'close' }) } catch { /* It may already have been closed. */ } }
  for (let i = 0; i < 50 && (await peer.list()).length; i++) await delay(100)
  await peer.stop()
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
