import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { InstancePeer } from './InstancePeer'
import type { InstanceConfig, InstanceSnapshot, InstanceResult } from '../src/shared/instances'

export async function launchRepairInstance(taskFile: string, cwd: string, requestId: string, peer: Pick<InstancePeer, 'list' | 'dispatch'>, launch: (instance: InstanceConfig) => Promise<void>, executable: string, worker: string) {
  const quote = (text: string) => "'" + text.replace(/'/g, "''") + "'"
  const script = join(dirname(taskFile), 'run.ps1')
  const source = `$ErrorActionPreference='Stop'\n$env:P4LAB_TOKEN=[Environment]::GetEnvironmentVariable('P4LAB_TOKEN','User')\n$env:APIROUTER_API_KEY=[Environment]::GetEnvironmentVariable('APIROUTER_API_KEY','User')\n$env:ELECTRON_RUN_AS_NODE='1'\ntry { & ${quote(executable)} ${quote(worker)} ${quote(taskFile)} } finally { Remove-Item Env:P4LAB_TOKEN -ErrorAction SilentlyContinue; Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }\n`
  writeFileSync(script, '\uFEFF' + source, 'utf8')
  const name = `A1 Review 回修 #${requestId} ${randomUUID().slice(0, 6)}`
  await launch({ name, group: 'A1 自动化', cwd })
  const deadline = Date.now() + 20000
  let target: InstanceSnapshot | undefined
  while (Date.now() < deadline) {
    const candidates = (await peer.list()).filter((s) => s.name === name && s.group === 'A1 自动化' && s.cwd.toLowerCase() === cwd.toLowerCase() && s.sessions.length === 1 && s.activeSessionId && !s.sessions[0].exited)
    if (candidates.length === 1) { target = candidates[0]; break }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  if (!target) throw new Error('回修实例未就绪，未向其他实例发送')
  const result = await peer.dispatch(target.id, { type: 'pack', sessionId: target.activeSessionId, pack: { id: `repair-${requestId}`, name: 'A1 指定任务回修', launchCommand: `& powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${quote(script)}`, autoSubmit: true } }) as InstanceResult
  if (!result.ok || result.uncertain) throw new Error('回修任务送达结果未知')
  return target.id
}
