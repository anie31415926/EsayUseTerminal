import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import console from 'node:console'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { createCodexTestHome } from './codex-test-home.mjs'

const directory = await mkdtemp(join(tmpdir(), 'spark-vbs-startup-'))
const codexHome = await createCodexTestHome(directory, process.cwd())
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const count = Number(process.argv[2] || 5)
assert.ok(Number.isInteger(count) && count > 0 && count <= 20)
const profiles = []
const liveProfiles = new Map()
async function events(profile) {
  try { return (await readFile(join(profile, 'lifecycle.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)) }
  catch { return [] }
}
async function until(check, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(100)
  }
  throw new Error('VBS startup timed out')
}
try {
  for (let run = 0; run < count; run++) {
    const profile = join(directory, `profile-${run}`)
    profiles.push(profile)
    const env = { ...codexHome.env, SPARK_USER_DATA: profile }
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'SPARK_AUTO_PACK', 'SPARK_ELECTRON_EXECUTABLE']) delete env[key]
    const startedAt = Date.now()
    liveProfiles.set(profile, startedAt)
    const script = spawn('wscript.exe', ['//B', '//Nologo', resolve('启动-静默.vbs')], { cwd: process.cwd(), env, windowsHide: true, stdio: 'ignore' })
    const scriptExit = once(script, 'exit')
    assert.equal((await scriptExit)[0], 0, 'VBS reported a startup failure')
    const started = await until(async () => (await events(profile)).find(event => event.phase === 'started'))
    assert.ok((await events(profile)).some(event => event.phase === 'window-ready'), 'VBS returned before window initialization was confirmed')
    const state = await until(() => {
      const query = `Get-Process -Id ${started.pid} -ErrorAction SilentlyContinue | Select-Object Id,MainWindowTitle,@{n='handle';e={$_.MainWindowHandle.ToInt64()}} | ConvertTo-Json -Compress`
      const result = execFileSync('powershell.exe', ['-NoProfile', '-Command', query], { windowsHide: true, encoding: 'utf8' }).trim()
      const state = result ? JSON.parse(result) : null
      return state?.handle ? state : null
    }, 17000)
    assert.ok(state.MainWindowTitle, 'Visible window had no application title')
    console.log(`PASS real VBS cold start ${run + 1}/${count}: visible window PID ${started.pid} in ${Date.now() - startedAt}ms`)
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${started.pid}).CloseMainWindow() | Out-Null`], { windowsHide: true })
    await until(() => !alive(started.pid))
    assert.ok((await events(profile)).some(event => event.phase === 'exited'), 'Window did not complete a normal shutdown')
    liveProfiles.delete(profile)
  }
} catch (error) {
  for (const profile of profiles) console.error(JSON.stringify(await events(profile)))
  throw error
} finally {
  for (const [profile, startedAt] of liveProfiles) {
    for (const event of await events(profile)) {
      if (event.phase !== 'started' || !alive(event.pid)) continue
      // Reject a recycled PID: the test process must predate its own startup log.
      const query = `(Get-Process -Id ${event.pid} -ErrorAction SilentlyContinue).StartTime.ToUniversalTime().ToString('o')`
      let created
      try { created = Date.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', query], { windowsHide: true, encoding: 'utf8', timeout: 5000 }).trim()) }
      catch { continue }
      if (!(created >= startedAt && created <= Date.parse(event.time))) continue
      try { execFileSync('taskkill.exe', ['/PID', String(event.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }) } catch { /* Already exited. */ }
    }
  }
  await codexHome.assertUserConfigUnchanged()
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
