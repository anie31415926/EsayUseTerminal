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

async function module(path) {
  const r = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' })
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`)
}
const root = await mkdtemp(join(tmpdir(), 'spark-dispatch-window-'))
assert.ok(resolve(root).startsWith(resolve(tmpdir()) + '\\'))
const cwd = join(root, 'workspace'); await mkdir(cwd)
await writeFile(join(root, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "${resolve('tests/fixtures/pack-composer.mjs')}"\r\n`)
const { InstancePeer } = await module('electron/InstancePeer.ts')
const { ReviewDispatch, readDispatchThread, readDispatchTaskMarker } = await module('electron/ReviewDispatch.ts')
const peer = new InstancePeer(root, true, () => ({}), async () => ({}))
const started = []
async function until(check, label) {
  for (let i = 0; i < 200; i++) { const result = await check(); if (result) return result; await delay(100) }
  throw new Error('Timeout ' + label)
}
try {
  for (const draft of ['', 'USER_DRAFT_PRESERVE']) {
    const resultPath = join(root, draft ? 'occupied.json' : 'empty.json')
    const env = { ...process.env, SPARK_USER_DATA: root, SPARK_INSTANCE_CONFIG: JSON.stringify({ name: draft ? 'occupied' : 'empty', group: 'test', cwd }), SPARK_PACK_RESULT: resultPath, SPARK_DISPATCH_TICKET: draft ? '859698' : '000000', SPARK_FIXTURE_DRAFT: draft }
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'; env[pathKey] = root + ';' + env[pathKey]
    for (const k of ['SPARK_MANAGER_ONLY', 'SPARK_AUTO_PACK', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
    const child = spawn(process.execPath, ['scripts/launch.mjs', '--silent'], { env, windowsHide: true, stdio: 'ignore' })
    assert.equal(await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) }), 0)
    const target = await until(async () => (await peer.list()).find((i) => i.name === (draft ? 'occupied' : 'empty') && i.sessions.length === 1), 'terminal registration'); started.push(target.id)
    const session = target.sessions[0].id
    assert.equal((await peer.dispatch(target.id, { type: 'pack', sessionId: session, pack: { id: 'fixture', name: 'fixture', launchCommand: 'codex', autoSubmit: true } })).ok, true)
    await until(async () => (await peer.list()).find((i) => i.id === target.id)?.preview.includes('transport fixture'), 'mock composer')
    await delay(1000)
    const b = { requestId: '2090381', cl: '7522486', ticket: '859698', cwd, instanceId: target.id, instanceStartedAt: target.startedAt, sessionId: session,
      threadId: '01a1ed55-827b-7181-a37d-1472770eb56e', autoReshelve: false, enabled: true }
    const snapshot = { id: b.requestId, cl: b.cl, description: '#859698 fixture [check --manual @*ouye]', autoSubmit: false, manualSubmit: true, status: 'REVIEWING', finalCl: '', patchId: draft ? '2' : '1', ai: { status: 'completed', verdict: 'FAILED', digest: 'a'.repeat(64), markdown: 'local transport fixture, not a real defect' } }
    const home = join(root, 'native-log-fixture')
    const date = new Date(Number.parseInt(b.threadId.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10).split('-')
    const directory = join(home, 'sessions', ...date); await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `rollout-${b.threadId}.jsonl`), [
      { type: 'session_meta', payload: { id: b.threadId, cwd } },
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: '#859698 / CL7522486 fixture complete' } }
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    if (!draft) assert.ok(!(await peer.list()).find((i) => i.id === target.id).preview.includes('#859698'))
    const controller = new ReviewDispatch(join(root, draft ? 'occupied-controller' : 'empty-controller'), peer, async () => 'fake', async () => snapshot,
      (id, path) => readDispatchThread(id, path, home), (binding) => readDispatchTaskMarker(binding, home))
    await controller.arm(b, [b.requestId]); await controller.observe(snapshot); await delay(1600); await controller.observe(snapshot)
    if (draft) {
      assert.equal(controller.status().jobs[0].state, 'uncertain')
      await assert.rejects(readFile(resultPath), { code: 'ENOENT' })
      assert.equal(await readFile(resultPath + '.txt', 'utf8'), draft)
    } else {
      assert.equal(controller.status().jobs[0].state, 'delivered')
      const delivered = await until(async () => { try { return JSON.parse(await readFile(resultPath, 'utf8')) } catch { return false } }, 'native draft receipt')
      assert.equal(delivered.submissions, 1); assert.match(delivered.text, /A1 审查回修派单/); assert.match(delivered.text, /只保留本地回修/)
    }
    await peer.dispatch(target.id, { type: 'close' })
  }
  console.log('PASS native completion marker fallback -> exact live Spark tag -> full-draft injection; occupied draft preserved, no model/network/P4 writes')
} finally {
  for (const id of started) { try { await peer.dispatch(id, { type: 'close' }) } catch { /* Test-owned instance already closed. */ } }
  for (let i = 0; i < 50 && (await peer.list()).length; i++) await delay(100)
  await peer.stop(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
