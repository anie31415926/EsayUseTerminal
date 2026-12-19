import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCodexTestHome } from './codex-test-home.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'spark-codex-isolation-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const normal = join(root, 'normal-home')
  const runs = join(root, 'runs')
  await mkdir(normal)
  await mkdir(runs)
  await writeFile(join(normal, 'config.toml'), 'model_provider = "normal-provider"\n')
  await writeFile(join(normal, 'auth.json'), '{"secret":"must-not-copy"}')
  return { root, normal, runs }
}

test('real Codex tests isolate configuration, history and SQLite without copying credentials', async (t) => {
  const { root, normal, runs } = await fixture(t)
  const inherited = { CODEX_HOME: normal, codex_sqlite_home: normal, OPENAI_API_KEY: 'secret', openai_base_url: 'https://example.com', PATH: 'unchanged' }
  const sandbox = await createCodexTestHome(runs, root, inherited)
  await sandbox.assertIsolated()
  assert.notEqual(sandbox.env.CODEX_HOME, normal)
  assert.equal(sandbox.env.CODEX_SQLITE_HOME, sandbox.sqlite)
  assert.equal(sandbox.env.PATH, 'unchanged')
  assert.equal(sandbox.env.OPENAI_API_KEY, undefined)
  assert.equal(sandbox.env.openai_base_url, undefined)
  assert.equal(sandbox.env.codex_sqlite_home, undefined)
  await assert.rejects(readFile(join(sandbox.home, 'auth.json')), { code: 'ENOENT' })
  const config = await readFile(join(sandbox.home, 'config.toml'), 'utf8')
  assert.ok(config.includes('sqlite_home = ' + JSON.stringify(sandbox.sqlite)))
  assert.ok(config.includes('http://127.0.0.1:1/v1'))
  await sandbox.useLoopbackServer(43210)
  assert.ok((await readFile(join(sandbox.home, 'config.toml'), 'utf8')).includes('http://127.0.0.1:43210/v1'))
  await assert.rejects(sandbox.useLoopbackServer(0), /Invalid loopback port/)
  await sandbox.assertUserConfigUnchanged()
  assert.deepEqual(inherited, { CODEX_HOME: normal, codex_sqlite_home: normal, OPENAI_API_KEY: 'secret', openai_base_url: 'https://example.com', PATH: 'unchanged' })
})

test('tests refuse directories inside the normal home, including junction aliases', async (t) => {
  const { root, normal } = await fixture(t)
  await assert.rejects(createCodexTestHome(normal, root, { CODEX_HOME: normal }), /must not be inside/)
  const alias = join(root, 'alias')
  await symlink(normal, alias, 'junction')
  await assert.rejects(createCodexTestHome(alias, root, { CODEX_HOME: normal }), /must not be inside/)
})

test('launch guard fails closed when the test environment or config is changed', async (t) => {
  const { root, normal, runs } = await fixture(t)
  const sandbox = await createCodexTestHome(runs, root, { CODEX_HOME: normal })
  const command = await sandbox.command('codex --no-alt-screen')
  assert.ok(command.includes('$env:CODEX_HOME -ne '))
  assert.ok(command.includes('$env:CODEX_SQLITE_HOME -ne '))
  assert.ok(command.includes("refusing to launch' } else { codex --no-alt-screen }"))
  await appendFile(join(sandbox.home, 'config.toml'), '\n[tui]\nscreen_reader_detection_done = true\n')
  await sandbox.assertIsolated()
  sandbox.env.CODEX_HOME = normal
  await assert.rejects(sandbox.command('codex'), /Test CODEX_HOME changed/)
  sandbox.env.CODEX_HOME = sandbox.home
  await writeFile(join(sandbox.home, 'config.toml'), 'model_provider = "real-backend"')
  await assert.rejects(sandbox.command('codex'), /Unexpected test configuration/)
  await sandbox.assertUserConfigUnchanged()
})

test('test session verification requires isolated rollout metadata and checks for leaks', async (t) => {
  const { root, normal, runs } = await fixture(t)
  const sandbox = await createCodexTestHome(runs, root, { CODEX_HOME: normal })
  const relative = join('sessions', '2026', '11', '02')
  await mkdir(join(sandbox.home, relative), { recursive: true })
  const rows = [
    { type: 'session_meta', payload: { id: 'test-thread', model_provider: 'spark-local-test' } },
    { type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text: 'SPARK_LOCAL_KICKOFF' }] } }
  ].map((row) => JSON.stringify(row)).join('\n') + '\n'
  const file = join(relative, 'test.jsonl')
  await writeFile(join(sandbox.home, file), rows)
  assert.equal((await sandbox.verifySession('SPARK_LOCAL_KICKOFF')).id, 'test-thread')
  await assert.rejects(sandbox.verifySession('another-message'), /No matching Codex session/)
  await mkdir(join(normal, relative), { recursive: true })
  await writeFile(join(normal, file), rows)
  await assert.rejects(sandbox.verifySession('SPARK_LOCAL_KICKOFF'), /leaked into/)
  await writeFile(join(normal, 'config.toml'), 'changed')
  await assert.rejects(sandbox.assertUserConfigUnchanged(), /Normal Codex configuration changed/)
})
