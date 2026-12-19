import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { validRepairAuthorization, reviewReportDisposition, type RepairAuthorization, type RepairRun, type RepairState, type ReviewSnapshot } from '../src/shared/reviewMonitor'
import { captureGate, requireRepairable } from './repairGate'
import { fetchReview } from './ReviewMonitor'
import type { RepairTask } from './reviewRepairWorker'

type Launch = (taskFile: string, cwd: string, requestId: string) => Promise<string>
export class ReviewRepair {
  private state: RepairState = { enabled: false, runs: [], error: '' }
  private pending?: Promise<void>
  private directory: string
  private generation = 0
  private ownedRuns = new Set<string>()
  constructor(root: string, private credential: () => Promise<string>, private launch: Launch, private read = fetchReview, private gate = captureGate) {
    this.directory = join(root, 'review-monitor')
    try {
      const saved = JSON.parse(readFileSync(join(this.directory, 'repairs.json'), 'utf8'))
      if (Array.isArray(saved.runs)) this.state.runs = saved.runs.slice(-100)
    } catch { /* Authorizations are never resumed automatically. */ }
    this.refreshReceipts()
  }
  status() { this.refreshReceipts(); return structuredClone(this.state) }
  async arm(a: RepairAuthorization, monitored: string[]) {
    if (!validRepairAuthorization(a) || !monitored.includes(a.requestId)) throw new Error('请选择已监听请求、工作目录、需求单和原 CL，并确认工作区独占')
    if (this.pending || this.active()) throw new Error('上轮回修未收口，禁止另起写入')
    const generation = ++this.generation
    const s = await this.read(a.requestId, await this.credential(), new AbortController().signal)
    requireRepairable(a, s, false)
    await this.gate(a, s)
    if (generation !== this.generation) throw new Error('授权检查期间已停止，未启用')
    this.state.authorization = structuredClone(a); this.state.enabled = true; this.state.error = ''; this.save()
    return this.status()
  }
  pause() {
    if (!this.state.enabled && !this.ownedRuns.size) return this.status()
    this.generation++; this.state.enabled = false
    for (const run of this.state.runs) if (this.ownedRuns.has(run.id) && ['queued', 'preflight', 'repairing', 'reviewing', 'reshelving'].includes(run.state)) {
      writeFileSync(join(run.directory, 'cancel'), 'stop')
      run.message = '已请求停止；正在运行的写操作先保留现场，不回滚或自动重试'
    }
    this.save(); return this.status()
  }
  observe(snapshot: ReviewSnapshot): Promise<void> {
    this.refreshReceipts()
    if (!this.state.enabled || !this.state.authorization || snapshot.id !== this.state.authorization.requestId || this.pending) return Promise.resolve()
    this.pending = this.consider(snapshot).catch((error) => {
      this.state.enabled = false; this.state.error = error instanceof Error ? error.message.slice(0, 700) : '回修派发失败'; this.save()
    }).finally(() => { this.pending = undefined })
    return this.pending
  }
  private active() { return this.state.runs.some((r) => ['queued', 'preflight', 'repairing', 'reviewing', 'reshelving'].includes(r.state)) }
  private async consider(snapshot: ReviewSnapshot) {
    const a = this.state.authorization!
    if (snapshot.finalCl || !['REVIEWING', 'VERIFYING'].includes(snapshot.status)) { this.state.enabled = false; this.state.error = '请求已暂停、结束或正在提交，已停止回修'; this.save(); return }
    if (this.active() || reviewReportDisposition(snapshot) !== 'assess') return
    if (this.state.runs.some((r) => r.requestId === snapshot.id && r.patchId === snapshot.patchId)) return
    const runs = this.state.runs.filter((r) => r.requestId === snapshot.id)
    if (runs.length >= a.maxRounds) throw new Error('自动回修达到授权轮数上限，需人工检查')
    // Persist intent before any delivery. An uncertain send is never automatically repeated.
    const generation = this.generation
    const live = await this.read(a.requestId, await this.credential(), new AbortController().signal)
    requireRepairable(a, live)
    if (live.patchId !== snapshot.patchId || live.ai?.digest !== snapshot.ai?.digest) throw new Error('派发前报告已变化，停止并等待人工核对')
    const gate = await this.gate(a, live)
    if (!this.state.enabled || generation !== this.generation) return
    const directory = join(this.directory, 'runs', randomUUID()); mkdirSync(directory, { recursive: true })
    const run: RepairRun = { id: randomUUID(), requestId: live.id, patchId: live.patchId, digest: live.ai!.digest, round: runs.length + 1, state: 'queued', message: '已登记派发意图', directory }
    this.state.runs.push(run); this.ownedRuns.add(run.id); this.save()
    const task: RepairTask = { authorization: { ...a, cwd: realpathSync(a.cwd) }, snapshot: live, gate, directory }
    const taskFile = join(directory, 'task.json'); writeFileSync(taskFile, JSON.stringify(task))
    try {
      if (!this.state.enabled || generation !== this.generation) { run.state = 'cancelled'; this.save(); return }
      run.instanceId = await this.launch(taskFile, a.cwd, a.requestId)
      run.message = '已送入独立回修终端；输入送达不代表执行完成'; this.save()
    } catch { run.state = 'uncertain'; run.message = '启动或送达结果未知；禁止自动重试，请检查回修终端'; this.state.enabled = false; this.save() }
  }
  private refreshReceipts() {
    for (const run of this.state.runs) {
      const path = join(run.directory, 'receipt.json')
      if (!existsSync(path)) continue
      try {
        const receipt = JSON.parse(readFileSync(path, 'utf8'))
        if (typeof receipt.state === 'string' && typeof receipt.message === 'string') { run.state = receipt.state; run.message = receipt.message.slice(0, 1200) }
      } catch { /* A partial receipt never counts as completion. */ }
    }
    if (this.state.enabled && this.state.runs.some((r) => r.requestId === this.state.authorization?.requestId && ['uncertain', 'blocked', 'cancelled'].includes(r.state))) {
      this.state.enabled = false; this.state.error = '存在未收口回修，已暂停自动派发'
    }
  }
  private save() {
    mkdirSync(this.directory, { recursive: true }); const file = join(this.directory, 'repairs.json'); const temp = file + `.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(this.state)); renameSync(temp, file)
  }
}
