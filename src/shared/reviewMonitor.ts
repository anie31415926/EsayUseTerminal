export interface ReviewMonitorConfig { requestIds: string[]; intervalSeconds: number }
export interface DispatchBinding {
  requestId: string; cl: string; ticket: string; cwd: string
  instanceId: string; instanceStartedAt: number; sessionId: string; threadId: string
  autoReshelve: boolean; enabled: boolean; autoSubmit?: boolean
  activation?: { source: 'cli' | 'manager'; at: string; instanceId?: string; sessionId?: string; threadId?: string }
}
export interface DispatchJob {
  id: string; requestId: string; patchId: string; digest: string
  state: string; message: string; taskFile: string; resultFile: string
  retryOf?: string
  outcome?: string
}
export interface DispatchState { bindings: DispatchBinding[]; jobs: DispatchJob[] }
export function validDispatchBinding(value: unknown): value is DispatchBinding {
  if (!value || typeof value !== 'object') return false
  const b = value as DispatchBinding
  const id = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
  return validRepairAuthorization({ ...b, maxRounds: 3, exclusiveWorkspace: true })
    && id(b.instanceId) && id(b.sessionId) && id(b.threadId) && b.threadId[14] === '7'
    && Number.isSafeInteger(b.instanceStartedAt) && b.instanceStartedAt > 0 && typeof b.enabled === 'boolean'
    && (b.activation === undefined || (!!b.activation && ['cli', 'manager'].includes(b.activation.source)
      && typeof b.activation.at === 'string' && Number.isFinite(Date.parse(b.activation.at))
      && [b.activation.instanceId, b.activation.sessionId, b.activation.threadId].every((v) => v === undefined || id(v))))
}
export interface RepairAuthorization {
  requestId: string
  cwd: string
  cl: string
  ticket: string
  autoReshelve: boolean
  autoSubmit?: boolean
  maxRounds: number
  exclusiveWorkspace: boolean
}
export interface RepairRun {
  id: string; requestId: string; patchId: string; digest: string; round: number
  state: string; message: string; directory: string; instanceId?: string
}
export interface RepairState { enabled: boolean; authorization?: RepairAuthorization; runs: RepairRun[]; error: string }
export function validRepairAuthorization(value: unknown): value is RepairAuthorization {
  if (!value || typeof value !== 'object') return false
  const v = value as RepairAuthorization
  return /^[1-9]\d{0,11}$/.test(v.requestId) && /^[1-9]\d{0,11}$/.test(v.cl) && /^[1-9]\d{4,8}$/.test(v.ticket)
    // eslint-disable-next-line no-control-regex -- Paths cannot contain terminal controls.
    && typeof v.cwd === 'string' && /^[a-z]:[\\/]/i.test(v.cwd) && !/[\x00-\x1f]/.test(v.cwd)
    && typeof v.autoReshelve === 'boolean' && v.exclusiveWorkspace === true
    && (v.autoSubmit === undefined || typeof v.autoSubmit === 'boolean')
    && Number.isInteger(v.maxRounds) && v.maxRounds >= 1 && v.maxRounds <= 3
}
export interface ReviewSnapshot {
  id: string
  cl: string
  finalCl: string
  owner: string
  client?: string
  description?: string
  manualSubmit?: boolean
  autoSubmit?: boolean
  status: string
  stage: string
  patchId: string
  round: number
  jobs: { name: string; status: string; summary: string }[]
  approvals: string[]
  ai?: { status: string; stage: string; verdict: string; updatedAt: string; attention: boolean; markdown: string; digest: string }
}
export function reviewReportDisposition(snapshot: ReviewSnapshot): 'waiting' | 'assess' | 'clear' {
  const ai = snapshot.ai
  if (!snapshot.patchId || ai?.status !== 'completed' || !ai.digest || !ai.markdown.trim()) return 'waiting'
  // Skip only an explicit all-clear. Verdict enums are not a reliable findings schema.
  // Generic test suggestions alone do not constitute findings; uncertain prose goes to the Agent.
  let suggestionLevel = 0
  const body = ai.markdown.split(/\r?\n/).filter((line) => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line.trim())
    if (heading && suggestionLevel && heading[1].length <= suggestionLevel) suggestionLevel = 0
    if (heading && /^(?:测试建议|测试推荐|Test(?:ing)? suggestions)\s*$/i.test(heading[2])) suggestionLevel = heading[1].length
    return !suggestionLevel
  }).join('\n').replace(/[*_`]/g, '')
  const allClear = /(?:未发现|没有|不存在)(?:任何|确认的|确定的|可确认的)?(?:运行时|代码|功能|审查|需(?:要)?修复的|阻塞性)?(?:缺陷|问题)|(?:无审查问题|无待修问题|no (?:confirmed )?(?:issues|findings|defects)\b)/gi
  const clear = allClear.test(body)
  const remaining = body.replace(allClear, '').replace(/未发现语法问题/g, '')
  const finding = /\[(?:IMPORTANT|WARN(?:ING)?|CRITICAL|ERROR|FAIL(?:ED)?|REJECTED|CHANGES_REQUESTED|P[0-3])\]/i.test(ai.markdown)
    || /发现\s*[1-9]\d*\s*个|存在|缺失|缺少|遗漏|未覆盖|待修|需要修复|无法核验|无法核对|但是|however|\b(?:bug|defect|issue|finding)s?\b|(?:^|\n)\s*#{1,6}\s*(?:审查问题|问题清单)\s*(?:\n|$)/i.test(remaining)
  const syntaxOnly = /未发现语法问题/.test(body) && body.replace(/未发现语法问题|#{1,6}\s*语法问题修复总结|[-\s✅]/g, '') === ''
  return !ai.attention && !finding && (clear || syntaxOnly) ? 'clear' : 'assess'
}
export function submissionPolicyMatches(autoSubmit: boolean | undefined, snapshot: ReviewSnapshot) {
  // Bindings saved before platform auto-submit support retain their manual policy.
  return autoSubmit === true ? snapshot.autoSubmit === true
    : snapshot.autoSubmit === false && snapshot.manualSubmit === true
}
export interface ReviewObservation { checkedAt: string; snapshot: ReviewSnapshot }
export interface ReviewMonitorEvent { at: string; requestId: string; message: string }
export interface ReviewMonitorState {
  dispatch?: DispatchState
  automation?: { registration: { requestId: string; cl: string; ticket: string; mode: string }; state: string; message: string }[]
  running: boolean
  checking: boolean
  config: ReviewMonitorConfig
  lastCheckedAt: string
  nextCheckAt: string
  error: string
  observations: ReviewObservation[]
  events: ReviewMonitorEvent[]
}
export function parseRequestIds(value: string): string[] {
  const entries = value.trim().split(/[\s,，;；]+/).filter(Boolean)
  const ids = entries.map((entry) => {
    if (/^[1-9]\d{0,11}$/.test(entry)) return entry
    try {
      const url = new URL(entry)
      const match = /^\/p4lab\/change-requests\/([1-9]\d{0,11})\/?$/.exec(url.pathname)
      if (url.protocol === 'https:' && url.hostname === 'workflow.jn.bytedance.net' && !url.port && !url.username && !url.password && !url.search && !url.hash && match) return match[1]
    } catch { /* Validate the whole entry; never extract digits from arbitrary URLs. */ }
    throw new Error('请输入 P4Lab 请求编号或完整审查链接')
  })
  const unique = [...new Set(ids)]
  if (!unique.length || unique.length > 20) throw new Error('每次监听 1 至 20 个指定请求')
  return unique
}
export function validMonitorConfig(value: unknown): value is ReviewMonitorConfig {
  if (!value || typeof value !== 'object') return false
  const config = value as ReviewMonitorConfig
  return Array.isArray(config.requestIds) && config.requestIds.length >= 1 && config.requestIds.length <= 20
    && config.requestIds.every((id) => typeof id === 'string' && /^[1-9]\d{0,11}$/.test(id))
    && new Set(config.requestIds).size === config.requestIds.length
    && Number.isInteger(config.intervalSeconds) && config.intervalSeconds >= 30 && config.intervalSeconds <= 3600
}
