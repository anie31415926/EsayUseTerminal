import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync, realpathSync, lstatSync } from 'node:fs'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import type { RepairAuthorization, ReviewSnapshot } from '../src/shared/reviewMonitor'
import { submissionPolicyMatches, reviewReportDisposition } from '../src/shared/reviewMonitor'

const execute = promisify(execFile)
export interface GateFile { path: string; depot: string; action: string; digest: string; baseline: string }
export interface GateSnapshot { user: string; client: string; environment: string; files: GateFile[]; shelfIdentity: string }
export const p4labLockGuidance = '回修评估/本地写入沿用仓级公共上下文「用户授权的 P4Lab 锁例外」：仅 tools@ejj-kehuduan-nieteng_lock_for_p4lab_check_on_jn-edge-05_in_A1 的工具占用，不视为他人并改或直接 blocked。仍核验精确文件、原单、head/have、完整 shelf 与本地差异；其他/混合/无法核实持有者一律停止。必要时只解除目标本地只读属性，不解服务端锁、不改锁工作区。未取得原 CL opened 的修改只能留本地，上传仍须取得原 CL opened 并重验锁/摘要；不得宣称已进 shelf。'
export function hasBlockingP4Concurrency(row: Record<string, unknown>, user: string, client: string, allowToolLock = false) {
  const entries = Object.entries(row)
  const holders = entries.filter(([key]) => /^other(?:Open|Lock|LockGlobal)\d+$/.test(key))
    .flatMap(([, value]) => Array.isArray(value) ? value : [value])
  const flagged = ['otherOpen', 'otherLock', 'otherLockGlobal'].some((key) => row[key] !== undefined)
  if (row.ourLock !== undefined) return true
  if (!flagged && !holders.length) return false
  if (!allowToolLock || user !== 'ejj-kehuduan-nieteng' || client !== 'Project-A1-ejj-kehuduan-nieteng-trunk') return true
  const expected = 'tools@ejj-kehuduan-nieteng_lock_for_p4lab_check_on_jn-edge-05_in_A1'
  // fstat lock flags can be empty strings. Require complete, exact holder evidence.
  const opens = entries.filter(([key]) => /^otherOpen\d+$/.test(key)).map(([, value]) => value)
  return !opens.length || Number(row.otherOpen) !== opens.length || holders.some((value) => value !== expected)
    || entries.some(([key, value]) => /^otherAction\d+$/.test(key) && value !== 'edit')
    || ['otherLock', 'otherLockGlobal'].some((flag) => row[flag] !== undefined && !entries.some(([key]) => new RegExp(`^${flag}\\d+$`).test(key)))
}
const md5 = (data: Buffer | string) => createHash('md5').update(data).digest('hex')
export const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export function safePath(root: string, path: string) {
  // eslint-disable-next-line no-control-regex -- Reject shell controls and P4 wildcard/revision syntax.
  if (!path || /[\x00-\x1f*?%@#]/.test(path) || isAbsolute(path) || path.includes(':')) throw new Error('文件范围无效')
  const absolute = resolve(root, path); const rel = relative(root, absolute)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('文件越出工作区')
  let current = root
  for (const part of rel.split(sep)) { current = join(current, part); if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('回修范围不能经过链接目录') }
  return absolute
}
export async function p4(cwd: string, args: string[], environment?: string) {
  const python = process.env.SPARK_REPAIR_PYTHON || 'python'
  const script = join(cwd, '.agents/skills/p4-cli/scripts/p4_cli.py')
  if (!existsSync(script)) throw new Error('工作目录没有受控 P4 包装器')
  const { stdout } = await execute(python, ['-X', 'utf8', script, '--cwd', cwd, ...(environment ? ['--environment-snapshot', environment] : []), ...args], { cwd, windowsHide: true, timeout: 45000, maxBuffer: 8_000_000, encoding: 'utf8' })
  const r = JSON.parse(stdout)
  if (!r.ok || r.result?.outputLimited || r.result?.timedOut || (r.result && r.result.returncode !== 0)) throw new Error('P4 查询或操作失败，停止回修并保留现场')
  return r
}
export function shelfFiles(record: Record<string, string>): { depot: string; action: string; digest: string }[] {
  const result: { depot: string; action: string; digest: string }[] = []
  for (let i = 0; record['depotFile' + i]; i++) result.push({ depot: record['depotFile' + i], action: record['action' + i], digest: record['digest' + i] })
  if (Array.isArray(record.depotFile)) return (record.depotFile as unknown as string[]).map((depot, i) => ({ depot, action: (record.action as unknown as string[])[i], digest: (record.digest as unknown as string[])[i] }))
  return result
}
export function requireRepairable(a: RepairAuthorization, s: ReviewSnapshot, requireFinding = true) {
  if (s.id !== a.requestId || s.cl !== a.cl || !new RegExp(`#${a.ticket}(?!\\d)`).test(s.description || '')) throw new Error('请求、CL 或需求单不匹配')
  if (s.finalCl || !['REVIEWING', 'VERIFYING'].includes(s.status)) throw new Error('请求已暂停、结束或进入提交阶段，不再回修旧 pending')
  if (requireFinding && reviewReportDisposition(s) !== 'assess') throw new Error('没有同轮已完成的待评估 AI 问题报告')
  if (!submissionPolicyMatches(a.autoSubmit, s)) throw new Error('平台入库设置与本单授权计划不匹配，停止回修')
}
export async function captureGate(a: RepairAuthorization, s: ReviewSnapshot, compareShelf = true, run = p4): Promise<GateSnapshot> {
  requireRepairable(a, s, false)
  const cwd = realpathSync(a.cwd)
  const env = await run(cwd, ['environment'])
  const e = env.environment
  if (realpathSync(e.workspaceRoot).toLowerCase() !== cwd.toLowerCase() || e.user !== s.owner || e.client !== s.client || e.clientOwner !== e.user) throw new Error('P4 owner/client/工作区与请求不匹配')
  const snapshot = env.environmentSnapshot
  const form = (await run(cwd, ['run', '--', 'change', '-o', a.cl], snapshot)).result.records[0]
  if (form.Status !== 'pending' || form.User !== e.user || form.Client !== e.client || !new RegExp(`#${a.ticket}(?!\\d)`).test(form.Description || '')) throw new Error('原 pending 归属或需求单已变化')
  if (a.autoReshelve) {
    const checks = String(form.Description || '').match(/\[check(?:\s+[^\]]*)?\]/g) || []
    if (checks.length !== 1 || /\s--manual(?:\s|\])/.test(checks[0]) !== (a.autoSubmit !== true)
      || checks[0] !== (s.description?.match(/\[check(?:\s+[^\]]*)?\]/g) || [])[0]) throw new Error('原 CL 提审标记或平台入库设置已变化，禁止自动上传')
  }
  const described = (await run(cwd, ['run', '--', 'describe', '-s', '-S', a.cl], snapshot)).result.records[0]
  const entries = shelfFiles(described)
  if (!entries.length || entries.length > 100) throw new Error('原 shelf 为空或超出自动回修文件预算')
  const stream = e.clientStream + '/'
  const files: GateFile[] = []
  for (const entry of entries) {
    if (!entry.depot.startsWith(stream) || !/^[a-f0-9]{32}$/i.test(entry.digest || '') || !['edit', 'add'].includes(entry.action)) throw new Error('shelf 存在删除/移动或缺少摘要，需人工处理')
    const path = entry.depot.slice(stream.length); const absolute = safePath(cwd, path)
    if (!existsSync(absolute)) throw new Error('目标缺本地工作副本；请先沿原 CL 取回，不能自动覆盖文件')
    const bytes = readFileSync(absolute)
    const normalized = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    if (compareShelf && ![md5(bytes), md5(normalized)].includes(entry.digest.toLowerCase())) throw new Error('本地与待审 shelf 不同，可能有并行修改；请先人工对齐快照')
    files.push({ path, depot: entry.depot, action: entry.action, digest: entry.digest, baseline: sha256(bytes) })
  }
  const inspected = await run(cwd, ['run', ...files.flatMap((f) => ['--filespec', f.path]), '--', 'fstat', '-Oa'], snapshot)
  if (inspected.result.records.length !== files.length) throw new Error('文件状态不完整')
  for (const row of inspected.result.records) {
    if (row.unresolved || hasBlockingP4Concurrency(row, e.user, e.client, compareShelf) || (row.action && row.change !== a.cl) || (row.headRev && row.haveRev !== row.headRev)) throw new Error('存在非豁免并行 opened/锁、未合并或版本漂移，停止回修')
  }
  const opened = (await run(cwd, ['run', '--', 'opened', '-c', a.cl], snapshot)).result.records
  if (opened.some((row: Record<string, string>) => row.depotFile && !files.some((f) => f.depot === row.depotFile)
    && (compareShelf || !row.depotFile.startsWith(stream + `changereviews/CL${a.cl}/`)))) throw new Error('原 CL 存在 shelf 之外的本地改动，停止自动回修')
  return { user: e.user, client: e.client, environment: snapshot, files, shelfIdentity: sha256(JSON.stringify(entries)) }
}
