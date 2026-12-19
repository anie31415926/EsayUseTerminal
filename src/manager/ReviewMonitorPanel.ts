import { createElement, Radio, X, RefreshCw, Save, ExternalLink } from 'lucide'
import { parseRequestIds, reviewReportDisposition, type ReviewMonitorState, type RepairState } from '../shared/reviewMonitor'
import { instanceLabel, type InstanceSnapshot } from '../shared/instances'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag); node.className = className; node.textContent = text; return node
}
function action(symbol: typeof Radio, label: string, run: () => void, text = '') {
  const node = element('button', text ? 'mgr-button' : 'mgr-icon', '')
  node.type = 'button'; node.title = label; node.setAttribute('aria-label', label)
  node.append(createElement([symbol[0], { ...symbol[1], width: 16, height: 16, 'aria-hidden': 'true' }, symbol[2]]))
  if (text) node.append(document.createTextNode(text))
  node.onclick = run; return node
}
const localTime = (value: string) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '尚未检查'

export class ReviewMonitorPanel {
  readonly button = action(Radio, '打开 P4Lab 审查监听', () => { void this.open() })
  private state?: ReviewMonitorState
  private dialog?: HTMLDialogElement
  private ids?: HTMLTextAreaElement
  private interval?: HTMLInputElement
  private toggle?: HTMLInputElement
  private status?: HTMLElement
  private error?: HTMLElement
  private results?: HTMLElement
  private records?: HTMLElement
  private save?: HTMLButtonElement
  private check?: HTMLButtonElement
  private repairs?: RepairState
  private repairRequest?: HTMLSelectElement
  private repairCwd?: HTMLInputElement
  private repairTicket?: HTMLInputElement
  private repairCl?: HTMLInputElement
  private repairToggle?: HTMLInputElement
  private reshelve?: HTMLInputElement
  private exclusive?: HTMLInputElement
  private repairStatus?: HTMLElement
  private repairRuns?: HTMLElement
  private dispatchToggle?: HTMLInputElement
  private dispatchTarget?: HTMLSelectElement
  private dispatchThread?: HTMLInputElement
  private dispatchUpload?: HTMLInputElement
  private dispatchStatus?: HTMLElement
  private dispatchInstances: InstanceSnapshot[] = []
  private busy = false
  private localError = ''
  private renderedResults = ''
  private refreshing = false
  private timer = setInterval(() => { void this.refresh() }, 1500)

  constructor() { void this.refresh() }
  private async refresh() {
    if (this.refreshing) return
    this.refreshing = true
    try {
      this.state = await window.spark.reviewMonitor.status(); this.repairs = await window.spark.reviewMonitor.repairStatus()
      if (this.dialog?.open) this.dispatchInstances = await window.spark.instances.list()
      this.render()
    }
    catch { this.button.title = 'P4Lab 监听暂不可用' }
    finally { this.refreshing = false }
  }
  private async open() {
    await this.refresh()
    if (this.dialog?.open) { this.dialog.focus(); return }
    const dialog = element('dialog', 'mgr-dialog mgr-review-dialog')
    dialog.setAttribute('aria-label', 'P4Lab 审查监听')
    const heading = element('div', 'mgr-review-heading')
    heading.append(element('h2', '', 'P4Lab 审查监听'), action(X, '关闭审查监听面板', () => dialog.close()))
    this.toggle = element('input'); this.toggle.type = 'checkbox'; this.toggle.setAttribute('role', 'switch'); this.toggle.setAttribute('aria-label', '启用 P4Lab 监听')
    this.toggle.onchange = () => { void this.changeRunning(this.toggle!.checked) }
    const switchLabel = element('label', 'mgr-check'); switchLabel.append(this.toggle, document.createTextNode('监听'))
    this.status = element('p', 'mgr-muted'); this.status.setAttribute('role', 'status')
    const controls = element('div', 'mgr-review-controls'); controls.append(switchLabel, this.status)
    this.ids = element('textarea'); this.ids.setAttribute('aria-label', '指定 P4Lab 请求'); this.ids.rows = 3
    this.ids.placeholder = '请求编号或 P4Lab 审查链接'; this.ids.value = this.state?.config.requestIds.join('\n') || ''
    this.interval = element('input'); this.interval.type = 'number'; this.interval.min = '30'; this.interval.max = '3600'; this.interval.step = '1'
    this.interval.value = String(this.state?.config.intervalSeconds || 60); this.interval.setAttribute('aria-label', '监听间隔（秒）')
    const requestField = element('label', 'mgr-field'); requestField.append(element('span', '', '指定请求'), this.ids)
    const intervalField = element('label', 'mgr-field'); intervalField.append(element('span', '', '间隔（秒）'), this.interval)
    this.save = action(Save, '保存监听请求', () => { void this.perform(async () => { this.state = await window.spark.reviewMonitor.configure(this.config()) }) }, '保存')
    this.check = action(RefreshCw, '立即检查审查状态', () => { void this.perform(async () => { this.state = await window.spark.reviewMonitor.check() }) })
    const settings = element('div', 'mgr-review-settings'); settings.append(intervalField, this.save, this.check)
    const boundaries = element('div', 'mgr-review-boundaries'); boundaries.append(element('span', '', '入库：遵循平台流程'))
    this.error = element('p', 'mgr-form-error'); this.error.setAttribute('role', 'alert')
    this.results = element('div', 'mgr-review-results'); this.records = element('div', 'mgr-review-events')
    dialog.append(heading, controls, requestField, settings, boundaries, this.error, this.repairControls(), await this.dispatchControls(), this.results, element('h2', '', '变化记录'), this.records)
    dialog.addEventListener('close', () => { dialog.remove(); if (this.dialog === dialog) this.dialog = undefined; this.button.focus() }, { once: true })
    document.body.append(dialog); this.dialog = dialog; this.render(); dialog.showModal()
  }
  private config() {
    return { requestIds: parseRequestIds(this.ids!.value), intervalSeconds: Number(this.interval!.value) }
  }
  private repairControls() {
    const section = element('section', 'mgr-review-repair')
    this.repairToggle = element('input'); this.repairToggle.type = 'checkbox'; this.repairToggle.setAttribute('role', 'switch'); this.repairToggle.setAttribute('aria-label', '启用指定任务自动回修')
    this.repairToggle.onchange = () => { const enabled = this.repairToggle!.checked; void this.perform(async () => {
      if (!enabled) { this.repairs = await window.spark.reviewMonitor.pauseRepair(); return }
      const snapshot = this.state?.observations.find((o) => o.snapshot.id === this.repairRequest!.value)?.snapshot
      if (typeof snapshot?.autoSubmit !== 'boolean') throw new Error('请先检查本单的平台入库设置')
      this.repairs = await window.spark.reviewMonitor.armRepair({ requestId: this.repairRequest!.value, cwd: this.repairCwd!.value.trim(), ticket: this.repairTicket!.value.trim().replace(/^#/, ''), cl: this.repairCl!.value.trim(), maxRounds: 3, autoReshelve: this.reshelve!.checked, autoSubmit: snapshot.autoSubmit, exclusiveWorkspace: this.exclusive!.checked })
    }) }
    const label = element('label', 'mgr-check'); label.append(this.repairToggle, document.createTextNode('自动回修'))
    this.repairStatus = element('p', 'mgr-muted'); this.repairStatus.setAttribute('role', 'status')
    const heading = element('div', 'mgr-review-controls'); heading.append(label, this.repairStatus)
    this.repairRequest = element('select'); this.repairRequest.setAttribute('aria-label', '自动回修指定请求')
    for (const id of this.state?.config.requestIds || []) { const option = element('option', '', '#' + id); option.value = id; this.repairRequest.append(option) }
    const input = (name: string, value = '') => { const field = element('input'); field.setAttribute('aria-label', name); field.value = value; return field }
    this.repairCwd = input('回修工作目录', this.repairs?.authorization?.cwd || '')
    this.repairTicket = input('回修需求单号', this.repairs?.authorization?.ticket || '')
    this.repairCl = input('原 pending CL', this.repairs?.authorization?.cl || '')
    const updateBinding = () => {
      const snapshot = this.state?.observations.find((o) => o.snapshot.id === this.repairRequest!.value)?.snapshot
      if (snapshot) { this.repairCl!.value = snapshot.cl; this.repairTicket!.value = /#(\d+)/.exec(snapshot.description || '')?.[1] || '' }
    }
    this.repairRequest.onchange = updateBinding; updateBinding()
    const field = (name: string, node: HTMLElement) => { const label = element('label', 'mgr-field'); label.append(element('span', '', name), node); return label }
    const grid = element('div', 'mgr-repair-fields'); grid.append(field('指定请求', this.repairRequest), field('需求单', this.repairTicket), field('原 CL', this.repairCl), field('工作目录', this.repairCwd))
    this.reshelve = element('input'); this.reshelve.type = 'checkbox'; this.reshelve.setAttribute('aria-label', '授权更新原 shelf 并再次提审')
    const upload = element('label', 'mgr-check'); upload.append(this.reshelve, document.createTextNode('验证与复审通过后，更新原 shelf 并再次提审'))
    this.exclusive = element('input'); this.exclusive.type = 'checkbox'; this.exclusive.setAttribute('aria-label', '确认回修期间工作区不并行写入')
    const exclusive = element('label', 'mgr-check'); exclusive.append(this.exclusive, document.createTextNode('回修期间，此工作区不进行其他人工或 AI 写入'))
    this.repairRuns = element('div', 'mgr-review-events')
    section.append(heading, grid, upload, exclusive, this.repairRuns)
    return section
  }
  private async changeRunning(running: boolean) {
    await this.perform(async () => {
      if (running) this.state = await window.spark.reviewMonitor.configure(this.config())
      this.state = await window.spark.reviewMonitor.setRunning(running)
    })
  }
  private async dispatchControls() {
    const section = element('section', 'mgr-review-repair')
    this.dispatchToggle = element('input'); this.dispatchToggle.type = 'checkbox'; this.dispatchToggle.setAttribute('role', 'switch'); this.dispatchToggle.setAttribute('aria-label', '启用原终端自动派单')
    const label = element('label', 'mgr-check'); label.append(this.dispatchToggle, document.createTextNode('派回原终端'))
    this.dispatchStatus = element('p', 'mgr-muted')
    this.dispatchTarget = element('select'); this.dispatchTarget.setAttribute('aria-label', '自动派单原实例标签')
    this.dispatchInstances = await window.spark.instances.list()
    this.dispatchThread = element('input'); this.dispatchThread.setAttribute('aria-label', '原 Codex 会话 ID')
    this.dispatchUpload = element('input'); this.dispatchUpload.type = 'checkbox'; this.dispatchUpload.setAttribute('aria-label', '授权原 AI 验证后更新 shelf 再提审')
    const upload = element('label', 'mgr-check'); upload.append(this.dispatchUpload, document.createTextNode('原 AI 验证与复审后再提审'))
    this.dispatchToggle.onchange = () => { const enabled = this.dispatchToggle!.checked; void this.perform(async () => {
      if (!enabled) { await window.spark.reviewMonitor.pauseDispatch(); await this.refresh(); return }
      const [instanceId, sessionId] = this.dispatchTarget!.value.split('/')
      const targets = await window.spark.instances.list()
      const instance = targets.find((i) => i.id === instanceId); const session = instance?.sessions.find((s) => s.id === sessionId)
      if (!instance || !session) throw new Error('原实例/标签不可用')
      const snapshot = this.state?.observations.find((o) => o.snapshot.id === this.repairRequest!.value)?.snapshot
      if (typeof snapshot?.autoSubmit !== 'boolean') throw new Error('请先检查本单的平台入库设置')
      await window.spark.reviewMonitor.armDispatch({ requestId: this.repairRequest!.value, cl: this.repairCl!.value.trim(), ticket: this.repairTicket!.value.trim().replace(/^#/, ''), cwd: session.cwd || instance.cwd,
        instanceId, sessionId, instanceStartedAt: instance.startedAt, threadId: this.dispatchThread!.value.trim(), autoReshelve: this.dispatchUpload!.checked, autoSubmit: snapshot.autoSubmit, enabled: true,
        activation: { source: 'manager', at: new Date().toISOString() } })
      await this.refresh()
    }) }
    const targetLabel = element('label', 'mgr-field'); targetLabel.append(element('span', '', '原实例 / 标签'), this.dispatchTarget)
    const threadLabel = element('label', 'mgr-field'); threadLabel.append(element('span', '', '原会话 ID'), this.dispatchThread)
    section.append(label, this.dispatchStatus, targetLabel, threadLabel, upload)
    return section
  }
  private async perform(run: () => Promise<void>) {
    if (this.busy) return
    this.busy = true; this.localError = ''; this.render()
    try { await run() }
    catch (error) { this.localError = error instanceof Error ? error.message : '操作失败' }
    finally { this.busy = false; this.render() }
  }
  private render() {
    const state = this.state
    if (!state) return
    this.button.classList.toggle('is-listening', state.running)
    this.button.title = state.running ? 'P4Lab 监听中' : 'P4Lab 监听已关闭'
    if (!this.dialog) return
    const dispatch = state.dispatch
    if (this.dispatchToggle) {
      const binding = dispatch?.bindings.find((b) => b.enabled)
      const options = this.dispatchInstances.flatMap((i) => i.sessions.filter((s) => !s.exited).map((s) => ({ value: `${i.id}/${s.id}`, label: `${i.name} · ${instanceLabel(i.pid)} · ${s.title}` })))
      if (binding && !options.some((o) => o.value === `${binding.instanceId}/${binding.sessionId}`)) options.push({ value: `${binding.instanceId}/${binding.sessionId}`, label: `原终端已关闭 · ${binding.instanceId.slice(0, 8)}` })
      if (JSON.stringify([...this.dispatchTarget!.options].map((o) => ({ value: o.value, label: o.text }))) !== JSON.stringify(options)) {
        const selected = this.dispatchTarget!.value
        this.dispatchTarget!.replaceChildren(...options.map((o) => { const node = element('option', '', o.label); node.value = o.value; return node }))
        if (options.some((o) => o.value === selected)) this.dispatchTarget!.value = selected
      }
      this.dispatchToggle.checked = !!binding; this.dispatchToggle.disabled = this.busy
      for (const c of [this.dispatchTarget, this.dispatchThread, this.dispatchUpload]) c!.disabled = this.busy || !!binding
      if (binding) { this.dispatchTarget!.value = `${binding.instanceId}/${binding.sessionId}`; this.dispatchThread!.value = binding.threadId; this.dispatchUpload!.checked = binding.autoReshelve }
      const target = binding && this.dispatchInstances.find((i) => i.id === binding.instanceId && i.startedAt === binding.instanceStartedAt)
      const targetSession = target?.sessions.find((s) => s.id === binding?.sessionId && !s.exited)
      this.dispatchStatus!.textContent = binding ? `#${binding.ticket} · CR${binding.requestId} · ${target && targetSession ? `${target.name} · ${instanceLabel(target.pid)} · ${targetSession.title}` : '原终端已关闭'} · 线程 ${binding.threadId.slice(0, 8)}` : '未启用'
      this.dispatchStatus!.title = binding ? `实例 ${binding.instanceId}\n标签 ${binding.sessionId}\n线程 ${binding.threadId}\n启用来源 ${binding.activation ? `${binding.activation.source} · ${localTime(binding.activation.at)}\n来源实例 ${binding.activation.instanceId || '未记录'}\n来源标签 ${binding.activation.sessionId || '未记录'}\n来源线程 ${binding.activation.threadId || '未记录'}` : '历史绑定未记录'}` : ''
      const last = binding ? dispatch?.jobs.filter((j) => j.requestId === binding.requestId).at(-1) : dispatch?.jobs.at(-1)
      if (last) this.dispatchStatus!.textContent += ` · ${last.state} · ${last.message}`
    }
    this.toggle!.checked = state.running; this.toggle!.disabled = this.busy
    this.ids!.disabled = state.running || this.busy; this.interval!.disabled = state.running || this.busy
    if (state.running) this.ids!.value = state.config.requestIds.join('\n')
    this.save!.disabled = state.running || this.busy; this.check!.disabled = !state.running || state.checking || this.busy
    this.status!.textContent = `${state.running ? state.checking ? '检查中' : '运行中' : '已停止'} · ${localTime(state.lastCheckedAt)}`
    this.error!.textContent = this.localError || state.error
    if (this.repairs) {
      const ids = state.config.requestIds
      if (JSON.stringify([...this.repairRequest!.options].map((o) => o.value)) !== JSON.stringify(ids)) {
        const previous = this.repairRequest!.value
        this.repairRequest!.replaceChildren(...ids.map((id) => { const option = element('option', '', '#' + id); option.value = id; return option }))
        if (ids.includes(previous)) this.repairRequest!.value = previous
      }
      const enabled = this.repairs.enabled
      const authorization = this.repairs.authorization
      if (enabled && authorization) {
        this.repairRequest!.value = authorization.requestId; this.repairCwd!.value = authorization.cwd
        this.repairTicket!.value = authorization.ticket; this.repairCl!.value = authorization.cl
        this.reshelve!.checked = authorization.autoReshelve; this.exclusive!.checked = authorization.exclusiveWorkspace
      }
      this.repairToggle!.checked = enabled; this.repairToggle!.disabled = this.busy || (!state.running && !enabled)
      for (const control of [this.repairRequest, this.repairCwd, this.repairTicket, this.repairCl, this.reshelve, this.exclusive]) control!.disabled = enabled || this.busy
      this.repairStatus!.textContent = this.repairs.error || (enabled ? `已授权 #${authorization?.ticket} · CR${authorization?.requestId} · 最多 3 轮` : '未启用')
      this.repairRuns!.replaceChildren(
        ...(state.automation || []).slice(-6).reverse().map((e) => element('p', 'mgr-muted', `#${e.registration.ticket} · CR${e.registration.requestId} · ${e.state} · ${e.message}`)),
        ...this.repairs.runs.slice(-6).reverse().map((r) => element('p', 'mgr-muted', `#${r.requestId} · ${r.state} · ${r.message}`)))
    }
    const signature = JSON.stringify([state.observations, state.events])
    if (this.renderedResults === signature && this.results!.childNodes.length) return
    this.renderedResults = signature
    this.results!.replaceChildren()
    if (!state.observations.length) this.results!.append(element('p', 'mgr-muted', '暂无审查快照'))
    for (const observation of state.observations) {
      const s = observation.snapshot
      const row = element('section', 'mgr-review-result')
      const heading = element('div', 'mgr-review-heading')
      const title = element('h3', '', `#${s.id} · CL${s.cl}`)
      heading.append(title, action(ExternalLink, `打开审查 #${s.id}`, () => { window.open(`https://workflow.jn.bytedance.net/p4lab/change-requests/${s.id}`, '_blank', 'noopener') }))
      row.append(heading, element('p', '', `${s.status} · 第 ${s.round} 轮${s.finalCl ? ' · 最终 CL' + s.finalCl : ''}`))
      row.append(element('p', 'mgr-muted', `${s.owner} · 快照 ${localTime(observation.checkedAt)}`))
      if (s.ai) row.append(element('p', '', `AI ${s.ai.status} · ${s.ai.verdict || '无结论'}${s.ai.attention ? ' · 需要处理' : ''}`))
      const disposition = reviewReportDisposition(s)
      if (disposition !== 'waiting') row.append(element('p', 'mgr-muted', disposition === 'clear'
        ? 'AI 审查通过，无需回修；平台及人工 Review 状态另核验'
        : '报告待 Agent 判断；派单进度以绑定及任务回执为准'))
      for (const job of s.jobs) row.append(element('p', 'mgr-muted', `${job.name}：${job.status}`))
      if (s.ai?.markdown) {
        const details = element('details'); details.append(element('summary', '', 'AI 审查正文'), element('pre', 'mgr-review-markdown', s.ai.markdown)); row.append(details)
      }
      this.results!.append(row)
    }
    this.records!.replaceChildren(...state.events.slice(-12).reverse().map((event) => element('p', 'mgr-muted', `${localTime(event.at)} ${event.requestId ? '#' + event.requestId : ''} ${event.message}`)))
  }
  dispose() { clearInterval(this.timer); this.dialog?.close() }
}
