import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReviewMonitorConfig, ReviewMonitorState, ReviewObservation, ReviewSnapshot } from '../src/shared/reviewMonitor'
import { validMonitorConfig, reviewReportDisposition } from '../src/shared/reviewMonitor'

const API = 'https://api.jn.bytedance.net/p4lab-portal/v2/change-requests/'
const AI_API = 'https://jn-doxygen.bytedance.net/app/api/v1/reviews/'
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
type RecordValue = Record<string, unknown>
function record(value: unknown): RecordValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {} }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

export function readReviewDetail(body: unknown, id: string): { snapshot: ReviewSnapshot; aiReference?: { id: string; patch: string } } {
  const envelope = record(body)
  if (envelope.errorCode !== 0) throw new Error('P4Lab 认证或读取失败，请检查 Read token 和资源权限')
  const p = record(envelope.payload)
  if (text(p.id) !== id || !text(p.changelistId) || !text(p.status) || !text(p.latestRequestTime)) throw new Error('P4Lab 返回的请求身份或状态不完整')
  const snapshot: ReviewSnapshot = {
    id, cl: text(p.changelistId), finalCl: text(p.finalChangelistId), owner: text(record(p.submitter).p4Username),
    client: text(record(record(p.report).clientInfo).clientName), description: text(p.description),
    manualSubmit: record(p.report).canAutoSubmit === false && /\[check\s+[^\]]*--manual\b[^\]]*\]/.test(text(p.description)),
    autoSubmit: typeof record(p.report).canAutoSubmit === 'boolean' ? record(p.report).canAutoSubmit as boolean : undefined,
    status: text(p.status), stage: text(p.stage), patchId: text(p.latestRequestTime), round: array(p.requestTimes).length,
    jobs: [], approvals: array(p.approvals).map((approval) => JSON.stringify(approval)).sort()
  }
  let aiReference: { id: string; patch: string } | undefined
  for (const workflow of array(p.workflows)) for (const pipeline of array(record(workflow).pipelines)) for (const item of array(record(pipeline).jobs)) {
    const job = record(item); const report = record(job.report)
    snapshot.jobs.push({ name: `${text(record(workflow).name)} / ${text(job.jobFullName)}`, status: text(job.status), summary: text(report.summary) })
    if (typeof report.responseContent !== 'string') continue
    let response: RecordValue
    try { response = record(record(JSON.parse(report.responseContent)).data) } catch { continue }
    if (!response.review_id || !response.patch_id) continue
    if (text(response.review_id) !== id || text(response.patch_id) !== snapshot.patchId) throw new Error('AI 报告轮次与当前提审不符，已停止采用旧报告')
    if (aiReference && (aiReference.id !== text(response.review_id) || aiReference.patch !== text(response.patch_id))) throw new Error('AI 报告来源不唯一')
    aiReference = { id, patch: text(response.patch_id) }
  }
  snapshot.jobs.sort((a, b) => a.name.localeCompare(b.name))
  return { snapshot, aiReference }
}

export function attachMarkdown(snapshot: ReviewSnapshot, body: unknown): ReviewSnapshot {
  const envelope = record(body); const ai = record(envelope.data); const progress = record(ai.progress)
  if (envelope.success !== true || text(ai.review_id) !== snapshot.id || text(ai.patch_id) !== snapshot.patchId) throw new Error('AI 报告身份或轮次校验失败')
  if (!text(ai.status)) throw new Error('AI 报告缺少状态')
  const markdown = text(ai.result)
  if (ai.status === 'completed' && (!markdown.trim() || ai.content_format !== 'markdown')) throw new Error('AI 已完成但没有可读 Markdown，不能判定审查通过')
  return { ...snapshot, ai: {
    status: text(ai.status), stage: text(progress.stage), verdict: text(ai.review_status), updatedAt: text(ai.updated_at),
    attention: progress.requires_attention === true, markdown, digest: hash(markdown)
  } }
}

async function getJson(url: string, signal: AbortSignal, token?: string): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: token ? { 'PRIVATE-TOKEN': token, Accept: 'application/json' } : { Accept: 'application/json' }
  })
  if (!response.ok) throw new Error(`读取接口失败 HTTP ${response.status}`)
  // Bound response size while streaming; neither credentials nor arbitrary response errors enter logs.
  const reader = response.body?.getReader()
  if (!reader) throw new Error('接口返回空响应')
  const chunks: Uint8Array[] = []; let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 2_000_000) { await reader.cancel(); throw new Error('审查响应过大，已停止读取') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('接口未返回有效 JSON') }
}

export async function fetchReview(id: string, token: string, signal: AbortSignal): Promise<ReviewSnapshot> {
  const { snapshot, aiReference } = readReviewDetail(await getJson(API + id, signal, token), id)
  if (!aiReference) return snapshot
  // The P4Lab credential must never be forwarded to the separate report service.
  return attachMarkdown(snapshot, await getJson(`${AI_API}${id}/markdown-result?patch_id=${encodeURIComponent(aiReference.patch)}`, signal))
}

export class ReviewMonitor {
  private state: ReviewMonitorState
  private directory: string
  private lockFile: string
  private ownsLock = false
  private abort?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private pending?: Promise<void>

  constructor(root: string, config: ReviewMonitorConfig, private credential: () => Promise<string>, private read = fetchReview, private observe?: (snapshot: ReviewSnapshot) => Promise<void>) {
    this.directory = join(root, 'review-monitor')
    this.lockFile = join(this.directory, 'listener.lock')
    this.state = { running: false, checking: false, config, lastCheckedAt: '', nextCheckAt: '', error: '', observations: [], events: [] }
    this.loadHistory()
  }
  private loadHistory() {
    try {
      const saved = record(JSON.parse(readFileSync(join(this.directory, 'state.json'), 'utf8')))
      if (Array.isArray(saved.observations)) this.state.observations = saved.observations.slice(-20) as ReviewObservation[]
      if (Array.isArray(saved.events)) this.state.events = saved.events.slice(-100) as ReviewMonitorState['events']
    } catch { /* No prior observations; never restore a saved running flag. */ }
    this.prune()
  }

  status(): ReviewMonitorState { return structuredClone(this.state) }
  configure(config: ReviewMonitorConfig) {
    if (this.state.running || this.pending) throw new Error('请先停止监听，再修改请求清单')
    if (!validMonitorConfig(config)) throw new Error('监听配置无效')
    this.acquire()
    try { this.loadHistory(); this.state.config = structuredClone(config); this.prune(); this.save() }
    finally { this.release() }
    return this.status()
  }
  includeRequest(requestId: string) {
    if (this.state.config.requestIds.includes(requestId)) return this.status()
    const config = { ...this.state.config, requestIds: [...this.state.config.requestIds, requestId] }
    if (!validMonitorConfig(config)) throw new Error('监听清单已满或请求编号无效')
    if (!this.state.running) return this.configure(config)
    if (!this.ownsLock) throw new Error('当前管理器没有监听所有权')
    this.state.config = config; this.save()
    return this.status()
  }
  private prune() {
    const ids = new Set(this.state.config.requestIds)
    this.state.observations = this.state.observations.filter((o) => ids.has(o.snapshot?.id))
  }
  async start() {
    if (this.state.running) return this.status()
    if (!validMonitorConfig(this.state.config)) throw new Error('请先加入指定审查请求')
    if (this.pending) throw new Error('上次查询仍在停止，请稍候')
    this.acquire()
    this.loadHistory()
    this.abort = new AbortController(); this.state.running = true; this.state.error = ''
    try { this.event('', '监听已启动（只读）'); this.save() }
    catch (error) { this.state.running = false; this.release(); throw error }
    void this.check()
    return this.status()
  }
  stop() {
    this.state.running = false; this.state.nextCheckAt = ''; this.abort?.abort(); clearTimeout(this.timer)
    if (this.ownsLock) { try { this.event('', '监听已停止'); this.save() } finally { this.release() } }
    return this.status()
  }
  check(): Promise<void> {
    if (this.pending) return this.pending
    if (!this.state.running || !this.abort) return Promise.resolve()
    clearTimeout(this.timer)
    const signal = this.abort.signal
    this.pending = this.poll(signal).catch(() => {
      if (!signal.aborted) { this.state.error = '监听状态无法保存，已停止；请检查本机目录权限'; this.state.running = false; this.release() }
    }).finally(() => {
      this.pending = undefined; this.state.checking = false
      if (this.state.running && !signal.aborted) {
        this.state.nextCheckAt = new Date(Date.now() + this.state.config.intervalSeconds * 1000).toISOString()
        this.timer = setTimeout(() => { void this.check() }, this.state.config.intervalSeconds * 1000)
      }
    })
    return this.pending
  }
  private async poll(signal: AbortSignal) {
    this.state.checking = true; this.state.error = ''; this.state.nextCheckAt = ''
    try {
      const token = (await this.credential()).trim()
      if (!token) throw new Error('未配置 P4LAB_TOKEN；只需 Read 权限')
      for (const id of this.state.config.requestIds) {
        if (signal.aborted) return
        try {
          const snapshot = await this.read(id, token, signal)
          if (signal.aborted) return
          const old = this.state.observations.find((o) => o.snapshot.id === id)
          if (!old || JSON.stringify(old.snapshot) !== JSON.stringify(snapshot)) {
            const ai = snapshot.ai ? ` / AI ${snapshot.ai.status}${snapshot.ai.verdict ? ' · ' + snapshot.ai.verdict : ''}` : ''
            this.event(id, `${old ? '状态更新' : '首次快照'}：${snapshot.status} / 第 ${snapshot.round} 轮${ai}`)
          }
          if (reviewReportDisposition(snapshot) === 'clear' && (!old || old.snapshot.patchId !== snapshot.patchId
            || old.snapshot.ai?.digest !== snapshot.ai?.digest || reviewReportDisposition(old.snapshot) !== 'clear')) {
            this.event(id, 'AI 审查通过，无需回修（平台及人工 Review 状态另核验）')
          }
          const observation = { checkedAt: new Date().toISOString(), snapshot }
          this.state.observations = [...this.state.observations.filter((o) => o.snapshot.id !== id), observation]
          if (this.observe) await this.observe(snapshot)
        } catch (error) {
          if (signal.aborted) return
          // Only our sanitized messages are surfaced; unknown/network errors never echo request headers.
          const message = error instanceof Error && /^(P4Lab|AI |未配置|读取接口|接口|审查响应)/.test(error.message) ? error.message : '网络或服务读取失败'
          this.state.error = `#${id}：${message}`
          if (this.state.events.at(-1)?.message !== this.state.error) this.event(id, this.state.error)
        }
      }
      this.state.lastCheckedAt = new Date().toISOString()
    } catch {
      if (!signal.aborted) this.state.error = '无法读取 P4LAB_TOKEN，请配置本机用户环境变量（Read）'
    } finally { if (!signal.aborted) this.save() }
  }
  private event(requestId: string, message: string) {
    this.state.events.push({ at: new Date().toISOString(), requestId, message })
    this.state.events = this.state.events.slice(-100)
  }
  private save() {
    mkdirSync(this.directory, { recursive: true })
    const target = join(this.directory, 'state.json'); const temp = `${target}.${process.pid}.tmp`
    try { writeFileSync(temp, JSON.stringify(this.state)); renameSync(temp, target) }
    finally { if (existsSync(temp)) rmSync(temp) }
  }
  private acquire() {
    mkdirSync(this.directory, { recursive: true })
    if (existsSync(this.lockFile)) {
      let pid = 0
      try { pid = Number(readFileSync(this.lockFile, 'utf8')) } catch { /* Fail closed on unreadable locks. */ }
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('监听锁无效，请检查本机运行状态')
      try { process.kill(pid, 0); throw new Error('另一管理器正在监听，请先在原窗口关闭') }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
      rmSync(this.lockFile)
    }
    const fd = openSync(this.lockFile, 'wx')
    try { writeFileSync(fd, String(process.pid)); this.ownsLock = true } finally { closeSync(fd) }
  }
  private release() {
    if (!this.ownsLock) return
    try { if (readFileSync(this.lockFile, 'utf8') === String(process.pid)) rmSync(this.lockFile) } catch { /* A crashed lock is recovered by a later explicit start. */ }
    this.ownsLock = false
  }
}
