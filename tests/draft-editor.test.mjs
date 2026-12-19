import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import { build } from 'esbuild'
import electron from 'electron'
import { createPackage } from '@electron/asar'

async function fixture(t, respond) {
  const root = await mkdtemp(join(tmpdir(), 'spark-editor-client-'))
  const helper = join(root, 'draft-editor.cjs')
  const result = await build({ entryPoints: ['electron/draftEditorHelper.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: helper, metafile: true })
  assert.ok(Object.keys(result.metafile.inputs).every((file) => !file.includes('node_modules') && !file.endsWith('draftEditor.ts')), 'helper imports Electron or GUI bootstrap')
  const pipe = `\\\\.\\pipe\\spark-draft-${randomUUID()}`
  const requests = []; const saved = []; const sockets = new Set(); const children = new Set()
  const server = createServer((socket) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {})
    let buffer = ''; let request = false
    socket.setEncoding('utf8')
    socket.on('data', (data) => {
      buffer += data
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n')
        const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1)
        if (request) { saved.push(message); continue }
        request = true; requests.push(message)
        respond(socket, message)
      }
    })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve) })
  t.after(async () => {
    for (const child of children) child.kill()
    for (const socket of sockets) socket.destroy()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const run = (file, script = helper) => new Promise((resolve, reject) => {
    const child = spawn(electron, [script, '--spark-edit', file], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SPARK_DRAFT_PIPE: pipe }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
    children.add(child); let output = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('Node-only helper did not exit')) }, 10000)
    child.stdout.on('data', (chunk) => { output += chunk }); child.stderr.on('data', (chunk) => { output += chunk })
    child.once('error', reject)
    child.once('exit', (code) => { clearTimeout(timer); children.delete(child); resolve({ code, output }) })
  })
  return { root, helper, run, requests, saved }
}

test('Node-only editor helpers repeatedly save concurrent Unicode drafts and exit without Chromium', async (t) => {
  const { root, run, requests, saved } = await fixture(t, (socket, message) => socket.write(JSON.stringify({ text: message.text + '\n完整替换 😀' }) + '\n'))
  for (let round = 0; round < 3; round++) {
    const files = await Promise.all(Array.from({ length: 4 }, async (_, i) => {
      const file = join(root, `草稿 中文's ${round}-${i}.md`)
      await writeFile(file, `原文 ${round}-${i}\n\nquoted "text"`.repeat(500)); return file
    }))
    const originals = await Promise.all(files.map((file) => readFile(file, 'utf8')))
    const results = await Promise.all(files.map((file) => run(file)))
    assert.ok(results.every((result) => result.code === 0), JSON.stringify(results))
    for (const [i, file] of files.entries()) assert.equal(await readFile(file, 'utf8'), originals[i] + '\n完整替换 😀')
  }
  assert.equal(requests.length, 12); assert.equal(saved.length, 12)
  assert.ok(saved.every((message) => message.saved === true))
})

test('Node-only editor cancellation preserves the original draft and acknowledges its closure', async (t) => {
  const { root, run, saved } = await fixture(t, (socket) => socket.write('{"text":null}\n'))
  const file = join(root, 'cancel.md'); await writeFile(file, '保留原稿')
  assert.equal((await run(file)).code, 0)
  assert.equal(await readFile(file, 'utf8'), '保留原稿'); assert.deepEqual(saved, [{ saved: true }])
})

test('disconnection, malformed replies and helper timeout do not change or submit the file', async (t) => {
  const { root, run, helper, saved } = await fixture(t, (socket, message) => {
    if (message.text === 'disconnect') socket.destroy()
    else if (message.text === 'invalid') socket.write('{"text":42}\n')
  })
  const timeoutHelper = join(root, 'timeout.cjs')
  await build({ stdin: { contents: `import { runDraftEditorHelper } from ${JSON.stringify(resolve('electron/draftEditorClient.ts'))}; runDraftEditorHelper(100).catch(error => { console.error(error.message); process.exitCode = 1 })`, resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'cjs', outfile: timeoutHelper })
  for (const text of ['disconnect', 'invalid', 'timeout']) {
    const file = join(root, text + '.md'); await writeFile(file, text)
    const result = await run(file, text === 'timeout' ? timeoutHelper : helper)
    assert.equal(result.code, 1); assert.match(result.output, /closed|Invalid|timed out/)
    assert.equal(await readFile(file, 'utf8'), text)
  }
  assert.equal(saved.length, 0)
})

test('packaged ASAR helper runs in Electron Node mode with no external Node installation', async (t) => {
  const { root, helper, run } = await fixture(t, (socket) => socket.write('{"text":"packaged draft"}\n'))
  const source = join(root, 'source'); await mkdir(source)
  await writeFile(join(source, 'draft-editor.cjs'), await readFile(helper))
  const archive = join(root, 'app.asar'); await createPackage(source, archive)
  const file = join(root, 'packaged.md'); await writeFile(file, '')
  const result = await run(file, join(archive, 'draft-editor.cjs'))
  assert.equal(result.code, 0, result.output); assert.equal(await readFile(file, 'utf8'), 'packaged draft')
})
