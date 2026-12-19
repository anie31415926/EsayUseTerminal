import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import console from 'node:console'
import { build } from 'esbuild'
import { createCodexTestHome } from './codex-test-home.mjs'

const root = await mkdtemp(join(tmpdir(), 'spark-repair-codex-'))
const safeRoot = resolve(root)
assert.ok(safeRoot.startsWith(resolve(tmpdir()) + '\\'))
const home = await createCodexTestHome(root, root)
const secrets = ['P4LAB_TOKEN', 'APIROUTER_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY']
const saved = new Map([...secrets, 'CODEX_HOME', 'CODEX_SQLITE_HOME'].map((key) => [key, process.env[key]]))
let requests = 0
const server = createServer(async (request, response) => {
  if (!request.url.endsWith('/responses')) { response.writeHead(404).end(); return }
  requests++
  let body = ''; for await (const chunk of request) body += chunk
  const payload = JSON.parse(body)
  assert.ok(payload.input.some((item) => item.role === 'user' && item.content?.some((part) => part.text?.includes('REPAIR_LOOPBACK_ONLY'))))
  const text = JSON.stringify({ passed: true, summary: 'isolated native Codex transport' })
  const message = { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_test', status: 'in_progress', output: [] } })}\n\n`)
  response.write(`event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: message })}\n\n`)
  response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_test', object: 'response', status: 'completed', output: [message], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}\n\n`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  await home.useLoopbackServer(server.address().port)
  for (const key of secrets) delete process.env[key]
  process.env.CODEX_HOME = home.home; process.env.CODEX_SQLITE_HOME = home.sqlite
  await home.assertIsolated()
  const output = await build({ entryPoints: ['electron/reviewRepairWorker.ts'], bundle: true, write: false, platform: 'node', format: 'esm' })
  const { codex } = await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)
  const directory = join(root, 'run'); await mkdir(directory)
  const result = await codex({ directory, authorization: { cwd: root } }, 'review', 'REPAIR_LOOPBACK_ONLY 中文\nReturn the schema result. No tool calls.', globalThis.AbortSignal.timeout(45000))
  assert.equal(result.passed, true); assert.ok(requests > 0)
  await home.verifySession('REPAIR_LOOPBACK_ONLY 中文\nReturn the schema result. No tool calls.')
  await home.assertUserConfigUnchanged()
  console.log('PASS native Codex stdin/schema/JSONL completion verified; isolated history; loopback only; no model or P4 writes')
} finally {
  for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve))
  await rm(safeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
