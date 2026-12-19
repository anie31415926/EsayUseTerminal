import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { RepairAuthorization, ReviewSnapshot } from '../src/shared/reviewMonitor'
import { validRepairAuthorization, submissionPolicyMatches } from '../src/shared/reviewMonitor'
import type { ReviewMonitor } from './ReviewMonitor'
import type { ReviewRepair } from './ReviewRepair'
import { fetchReview } from './ReviewMonitor'

export interface AutomationRegistration {
  key: string
  requestId: string
  cwd: string
  cl: string
  ticket: string
  mode: 'monitor' | 'repair'
  exclusiveWorkspace: boolean
  autoSubmit?: boolean
}
interface Entry { registration: AutomationRegistration; state: string; message: string }
export function validRegistration(value: unknown): value is AutomationRegistration {
  if (!value || typeof value !== 'object') return false
  const r = value as AutomationRegistration
  return /^[a-f0-9]{64}$/.test(r.key) && ['monitor', 'repair'].includes(r.mode)
    && typeof r.exclusiveWorkspace === 'boolean'
    && (r.mode !== 'repair' || r.exclusiveWorkspace === true)
    && validRepairAuthorization({ ...r, exclusiveWorkspace: true, autoReshelve: true, maxRounds: 3 })
}
const authorization = (r: AutomationRegistration): RepairAuthorization => ({
  requestId: r.requestId, cwd: r.cwd, cl: r.cl, ticket: r.ticket,
  exclusiveWorkspace: r.exclusiveWorkspace, autoReshelve: true, autoSubmit: r.autoSubmit, maxRounds: 3
})

/** Local handoff only. Remote review creation and final submission remain elsewhere. */
export class ReviewAutomation {
  private entries: Entry[] = []
  private generation = 0
  private busy = false
  private observing?: Promise<void>
  private file: string
  constructor(root: string, private monitor: ReviewMonitor, private repairs: ReviewRepair,
    private credential: () => Promise<string>, private persistConfig: () => void, private read = fetchReview,
    private repairAvailable = () => true) {
    this.file = join(root, 'review-monitor', 'automation.json')
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'))
      if (Array.isArray(saved)) this.entries = saved.filter((e: Entry) => validRegistration(e.registration)).slice(-100)
      // A restart never revives a previous authorization, including a queued one.
      for (const e of this.entries) if (['waiting', 'active', 'registering'].includes(e.state)) {
        e.state = 'paused'; e.message = '管理器已重启；需本人重新授权，重复 connect 不会恢复'
      }
    } catch { /* No prior registrations. */ }
  }
  status() { return { entries: structuredClone(this.entries), monitor: this.monitor.status(), repair: this.repairs.status() } }
  pause(repairOnly = false) {
    this.generation++
    let changed = false
    for (const e of this.entries) if (['waiting', 'active', 'registering'].includes(e.state) && (!repairOnly || e.registration.mode === 'repair')) {
      e.state = 'paused'; e.message = '本人已停止；不会由重复提单/连接自动恢复'
      changed = true
    }
    if (changed) this.save()
  }
  async register(r: AutomationRegistration) {
    if (!validRegistration(r)) throw new Error('无效的提审自动接入绑定')
    if (r.mode === 'repair' && !this.repairAvailable()) throw new Error('请先停用原终端自动派单，避免双重派发')
    const old = this.entries.find((e) => e.registration.requestId === r.requestId || e.registration.key === r.key)
    if (old) {
      if (JSON.stringify(old.registration) !== JSON.stringify(r)) throw new Error('请求已有不同绑定；不覆盖或切换现有授权')
      return this.status()
    }
    if (this.busy) throw new Error('另一提审正在接入，请先查询状态；不要重提审')
    const repair = this.repairs.status()
    if (r.mode === 'repair' && (repair.enabled || this.entries.some((e) => e.registration.mode === 'repair' && ['waiting', 'active', 'registering'].includes(e.state)))) throw new Error('已有自动回修绑定，不能自动切换主任务')
    this.busy = true
    const generation = this.generation
    let entry: Entry | undefined
    try {
      const s = await this.read(r.requestId, await this.credential(), new AbortController().signal)
      this.identity(r, s)
      if (generation !== this.generation) throw new Error('检查期间已停止接入')
      entry = { registration: structuredClone(r), state: 'registering', message: '正在登记监听' }
      this.entries.push(entry); this.entries = this.entries.slice(-100); this.save()
      const state = this.monitor.status()
      if (!state.config.requestIds.includes(r.requestId)) {
        this.monitor.includeRequest(r.requestId)
        this.persistConfig()
      }
      entry.state = r.mode === 'repair' ? 'waiting' : 'active'
      entry.message = r.mode === 'repair' ? '等待可回修阶段及 P4 闸门' : '只读监听已登记'
      this.save()
      await this.monitor.start()
      await this.observe(s)
    } catch (error) {
      if (!entry) throw error
      if (entry.state !== 'paused') { entry.state = 'blocked'; entry.message = '接入失败，需人工核对；不会重提审或自动重试' }
      this.save()
    } finally { this.busy = false }
    return this.status()
  }
  observe(s: ReviewSnapshot): Promise<void> {
    if (this.observing) return this.observing
    this.observing = this.consider(s).finally(() => { this.observing = undefined })
    return this.observing
  }
  private async consider(s: ReviewSnapshot) {
    const entry = this.entries.find((e) => e.registration.requestId === s.id)
    if (!entry || !['waiting', 'active'].includes(entry.state)) return
    try {
      this.identity(entry.registration, s)
      if (entry.registration.mode !== 'repair') return
      if (entry.state === 'waiting') {
        if (s.status === 'INITIALIZING') return
        if (!this.repairAvailable()) throw new Error('原终端派单已启用，不再启动独立回修')
        const generation = this.generation
        await this.repairs.arm(authorization(entry.registration), this.monitor.status().config.requestIds)
        if (generation !== this.generation || entry.state !== 'waiting') { this.repairs.pause(); return }
        entry.state = 'active'; entry.message = '已授权回修及更新原 shelf；后续入库遵循本单平台流程'; this.save()
      }
      await this.repairs.observe(s)
      if (!this.repairs.status().enabled) { entry.state = 'blocked'; entry.message = this.repairs.status().error || '回修已停止，需人工核对'; this.save() }
    } catch (error) {
      if (entry.state === 'paused') return
      entry.state = 'blocked'; entry.message = error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message)
        ? error.message.slice(0, 300) : '身份、阶段、文件快照或 P4 闸门未通过；回修未启用，需人工核对'
      if (this.repairs.status().authorization?.requestId === s.id) this.repairs.pause()
      this.save()
    }
  }
  private identity(r: AutomationRegistration, s: ReviewSnapshot) {
    if (s.id !== r.requestId || s.cl !== r.cl || !new RegExp(`^#${r.ticket}(?!\\d)`).test(s.description || '') || (r.mode === 'repair' && !submissionPolicyMatches(r.autoSubmit, s))) throw new Error('请求、原 CL、需求单或平台入库设置不匹配')
    const stages = r.mode === 'monitor' ? ['INITIALIZING', 'REVIEWING', 'VERIFYING', 'SUBMITTABLE', 'SUBMITTING', 'SUBMITTED', 'POSTING', 'COMPLETED'] : ['INITIALIZING', 'REVIEWING', 'VERIFYING']
    if (!stages.includes(s.status) || (r.mode === 'repair' && s.finalCl)) throw new Error('请求已暂停、通过、提交或结束，不自动恢复回修')
  }
  private save() {
    mkdirSync(join(this.file, '..'), { recursive: true })
    const temp = this.file + `.${process.pid}.tmp`; writeFileSync(temp, JSON.stringify(this.entries)); renameSync(temp, this.file)
  }
}
