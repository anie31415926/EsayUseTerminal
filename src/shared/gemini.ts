/** Shared Gemini CLI / API model definitions, validation, and OSC constants. */

export const GEMINI_MODEL_KEY = 'spark.geminiModel'
export const GEMINI_ARGS_KEY = 'spark.geminiArgs'
export const DEFAULT_GEMINI_MODEL = 'hydrogen'
export const GEMINI_CAPABILITY_OSC = 7503
export const GEMINI_INPUT_READY_PATTERN = '(?:Type your message|^\\s*[>›❯*]\\s*$)'

export interface GeminiModelOption {
  id: string
  label: string
  description?: string
  isAuto?: boolean
}

export const BUILTIN_GEMINI_MODELS: readonly GeminiModelOption[] = [
  {
    id: 'hydrogen',
    label: 'hydrogen',
    description: '默认 Gemini 模型'
  },
  {
    id: 'auto',
    label: 'Auto（自动选择）',
    description: '由 Gemini CLI 自动为当前任务选择最合适的模型',
    isAuto: true
  },
  {
    id: 'gemini-3.1-pro-preview-customtools',
    label: 'gemini-3.1-pro-preview',
    description: '高复杂度推理与工具调用'
  },
  {
    id: 'gemini-3-flash-preview',
    label: 'gemini-3-flash-preview',
    description: '快速响应预览版'
  },
  {
    id: 'gemini-2.5-pro',
    label: 'gemini-2.5-pro',
    description: '稳定版强推理模型'
  },
  {
    id: 'gemini-3.8-flash',
    label: 'gemini-3.8-flash',
    description: '高吞吐快速模型'
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'gemini-3.5-flash-lite',
    description: '轻量极速模型'
  }
]

const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,120}$/

export function isValidGeminiModel(value: string): boolean {
  return MODEL_ID_RE.test(value.trim())
}

export function normalizeGeminiModel(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed || !isValidGeminiModel(trimmed)) return DEFAULT_GEMINI_MODEL
  return trimmed
}

export function normalizeGeminiArgs(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim()
  // eslint-disable-next-line no-control-regex -- Reject terminal control characters in CLI arguments.
  if (!trimmed || /[\r\n\x00-\x1f\x7f]/.test(trimmed)) return ''
  return trimmed.slice(0, 1000)
}

export function isGeminiLaunchCommand(command?: string | null): boolean {
  return Boolean(command && /^gemini(?:\s|$)/i.test(command.trim()))
}

/** Resolve an executable API model name when the user selected 'auto'. */
export function resolveApiGeminiModel(selected: string, available: readonly GeminiModelOption[] = BUILTIN_GEMINI_MODELS): string {
  const normalized = normalizeGeminiModel(selected)
  if (normalized !== 'auto') return normalized
  const preferred = available.find((m) => !m.isAuto && m.id === 'gemini-2.5-pro')
    ?? available.find((m) => !m.isAuto)
  return preferred?.id ?? 'gemini-2.5-pro'
}

/**
 * Parse output of `gemini --list-models` into model options.
 * Keeps `auto` first and deduplicates by id.
 */
export function parseGeminiModelList(output: string): GeminiModelOption[] {
  const seen = new Set<string>()
  const result: GeminiModelOption[] = []
  const lines = output.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim()
    if (!raw || /^Available Gemini Models:?$/i.test(raw)) continue
    if (/^(Description|Context limit):/i.test(raw)) continue
    const match = /^([a-zA-Z0-9._:/-]+)(?:\s+\(([^)]+)\))?$/.exec(raw)
    if (!match) continue
    const id = match[1]
    if (!isValidGeminiModel(id) || seen.has(id)) continue
    seen.add(id)
    const display = match[2]?.trim()
    const nextLine = lines[i + 1]?.trim() ?? ''
    const descMatch = /^Description:\s*(.+)$/i.exec(nextLine)
    result.push({
      id,
      label: id === 'auto' ? 'Auto（自动选择）' : (display || id),
      description: descMatch?.[1]?.trim(),
      isAuto: id === 'auto'
    })
  }
  if (!result.length) return [...BUILTIN_GEMINI_MODELS]
  if (!seen.has(DEFAULT_GEMINI_MODEL)) {
    result.unshift(BUILTIN_GEMINI_MODELS[0])
  }
  if (!seen.has('auto')) {
    result.push({ id: 'auto', label: 'Auto（自动选择）', description: '由 Gemini CLI 自动为当前任务选择最合适的模型', isAuto: true })
  }
  return result
}

export interface GeminiChatMessage {
  role: 'user' | 'model'
  text: string
}

export interface GeminiStatus {
  configured: boolean
  baseUrl: string
  defaultModel: string
  defaultArgs?: string
  models: GeminiModelOption[]
  hasApiKey: boolean
  cliAvailable: boolean
}

export interface GeminiChatRequest {
  model?: string
  messages: GeminiChatMessage[]
  systemPrompt?: string
}

export interface GeminiChatResponse {
  model: string
  text: string
  usage?: {
    promptTokens?: number
    candidatesTokens?: number
    totalTokens?: number
  }
}
