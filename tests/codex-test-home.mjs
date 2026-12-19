import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'

const provider = 'spark-local-test'
const quote = (value) => `'${value.replaceAll("'", "''")}'`
const digest = (value) => createHash('sha256').update(value).digest('hex')
const inside = (parent, child) => {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}
async function optionalRead(path) {
  try { return await readFile(path) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function canonical(path) {
  try { return await realpath(path) }
  catch (error) { if (error.code === 'ENOENT') return resolve(path); throw error }
}

/** Real-CLI regressions must never inherit the developer's credentials or history. */
export async function createCodexTestHome(root, workspace, inheritedEnv = process.env) {
  const parent = await realpath(root)
  const inheritedHome = Object.entries(inheritedEnv).find(([key]) => key.toUpperCase() === 'CODEX_HOME')?.[1]
  const protectedHomes = [...new Set(await Promise.all(
    [join(homedir(), '.codex'), inheritedHome].filter(Boolean).map(canonical)
  ))]
  assert.ok(protectedHomes.every((path) => !inside(path, parent)), 'Test directory must not be inside a normal CODEX_HOME')
  const originals = await Promise.all(protectedHomes.map(async (path) => ({ path, config: await optionalRead(join(path, 'config.toml')) })))
  const home = await mkdtemp(join(parent, 'codex-home-'))
  const sqlite = join(home, 'sqlite')
  await mkdir(sqlite)
  const marker = join(home, '.spark-test-home')
  await writeFile(marker, home)
  let config
  const writeConfig = async (port) => {
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid loopback port')
    config = [
      'check_for_update_on_startup = false',
      `model_provider = "${provider}"`,
      'model = "local-test-model"',
      'model_reasoning_effort = "low"',
      `sqlite_home = ${JSON.stringify(sqlite)}`,
      `log_dir = ${JSON.stringify(join(home, 'log'))}`,
      '',
      `[model_providers.${provider}]`,
      'name = "Spark isolated loopback test"',
      `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"',
      'requires_openai_auth = false',
      '',
      `[projects.${JSON.stringify(resolve(workspace))}]`,
      'trust_level = "trusted"',
      ''
    ].join('\n')
    await writeFile(join(home, 'config.toml'), config)
  }
  // Draft-only tests have no backend. Accidental submission fails locally.
  await writeConfig(1)
  const env = { ...inheritedEnv }
  for (const key of Object.keys(env)) {
    if (['CODEX_HOME', 'CODEX_SQLITE_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY'].includes(key.toUpperCase())) delete env[key]
  }
  env.CODEX_HOME = home
  env.CODEX_SQLITE_HOME = sqlite
  const assertIsolated = async () => {
    assert.equal(await realpath(home), home, 'Test home was redirected')
    assert.equal(await realpath(sqlite), sqlite, 'Test database directory was redirected')
    assert.ok(inside(parent, home) && protectedHomes.every((path) => !inside(path, home)), 'Unsafe test home')
    assert.equal(env.CODEX_HOME, home, 'Test CODEX_HOME changed')
    assert.equal(env.CODEX_SQLITE_HOME, sqlite, 'Test database environment changed')
    assert.equal((await readFile(marker, 'utf8')), home, 'Missing test-home ownership marker')
    // Codex appends TUI onboarding preferences on first launch. Keep the complete
    // transport/storage prefix immutable while allowing those trailing tables.
    assert.ok((await readFile(join(home, 'config.toml'), 'utf8')).startsWith(config), 'Unexpected test configuration')
  }
  return {
    home, sqlite, env, assertIsolated,
    async useLoopbackServer(port) { await assertIsolated(); await writeConfig(port) },
    async command(command) {
      await assertIsolated()
      // PowerShell profiles run after Electron starts; verify the actual shell too.
      return `if ($env:CODEX_HOME -ne ${quote(home)} -or $env:CODEX_SQLITE_HOME -ne ${quote(sqlite)}) { throw 'Codex test isolation lost; refusing to launch' } else { ${command} }`
    },
    async assertUserConfigUnchanged() {
      for (const original of originals) {
        const current = await optionalRead(join(original.path, 'config.toml'))
        assert.equal(current === null ? null : digest(current), original.config === null ? null : digest(original.config), 'Normal Codex configuration changed during the test')
      }
    },
    async verifySession(firstMessage) {
      await assertIsolated()
      const directory = join(home, 'sessions')
      for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
        const path = join(entry.parentPath ?? entry.path, entry.name)
        const rows = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
        const meta = rows.find((row) => row.type === 'session_meta')?.payload
        const messages = rows.filter((row) => row.type === 'response_item' && row.payload.role === 'user')
          .map((row) => (row.payload.content ?? []).map((part) => part.text ?? '').join(''))
        if (meta?.model_provider !== provider || !messages.includes(firstMessage)) continue
        for (const normal of protectedHomes) {
          await assert.rejects(stat(join(normal, relative(home, path))), { code: 'ENOENT' }, 'Test session leaked into the normal Codex home')
        }
        return { id: meta.id, path, messages }
      }
      throw new Error('No matching Codex session found in the isolated test home')
    }
  }
}
