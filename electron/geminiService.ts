import { ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Preferences } from './Preferences'
import {
  BUILTIN_GEMINI_MODELS,
  DEFAULT_GEMINI_MODEL,
  GEMINI_ARGS_KEY,
  GEMINI_MODEL_KEY,
  normalizeGeminiArgs,
  normalizeGeminiModel,
  parseGeminiModelList,
  resolveApiGeminiModel,
  type GeminiChatRequest,
  type GeminiChatResponse,
  type GeminiModelOption,
  type GeminiStatus
} from '../src/shared/gemini'

const execFileAsync = promisify(execFile)
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
const MODEL_LIST_CACHE_TTL_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 90_000

interface ApiConfig {
  apiKey: string
  baseUrl: string
}

function readApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const apiKey = (env['GEMINI_API_KEY'] || env['GOOGLE_API_KEY'] || '').trim()
  const rawBase = (env['GOOGLE_GEMINI_BASE_URL'] || DEFAULT_GEMINI_BASE_URL).trim().replace(/\/+$/, '')
  return { apiKey, baseUrl: rawBase || DEFAULT_GEMINI_BASE_URL }
}

/** Build the Gemini generateContent endpoint supporting both default Google API and custom proxy base URLs. */
export function buildGenerateContentUrl(baseUrl: string, model: string): string {
  const cleanBase = (baseUrl || DEFAULT_GEMINI_BASE_URL).trim().replace(/\/+$/, '')
  const encodedModel = encodeURIComponent(model)
  if (/\/v1(?:beta)?$/i.test(cleanBase)) {
    return `${cleanBase}/models/${encodedModel}:generateContent`
  }
  return `${cleanBase}/v1beta/models/${encodedModel}:generateContent`
}

export function extractResponseText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> }
    }>
  }
  const parts = record.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) return ''
  return parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
}

export function extractUsage(payload: unknown): GeminiChatResponse['usage'] | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const meta = (payload as {
    usageMetadata?: {
      promptTokenCount?: number
      candidatesTokenCount?: number
      totalTokenCount?: number
    }
  }).usageMetadata
  if (!meta) return undefined
  return {
    promptTokens: typeof meta.promptTokenCount === 'number' ? meta.promptTokenCount : undefined,
    candidatesTokens: typeof meta.candidatesTokenCount === 'number' ? meta.candidatesTokenCount : undefined,
    totalTokens: typeof meta.totalTokenCount === 'number' ? meta.totalTokenCount : undefined
  }
}

export class GeminiService {
  private cachedModels: GeminiModelOption[] | null = null
  private cachedAt = 0
  private cliAvailable = false

  constructor(private preferences: Preferences) {}

  getDefaultModel(): string {
    return normalizeGeminiModel(this.preferences.getItem(GEMINI_MODEL_KEY))
  }

  setDefaultModel(model: string): string {
    const normalized = normalizeGeminiModel(model)
    this.preferences.setItem(GEMINI_MODEL_KEY, normalized)
    return normalized
  }

  getDefaultArgs(): string {
    return normalizeGeminiArgs(this.preferences.getItem(GEMINI_ARGS_KEY))
  }

  setDefaultArgs(args: string): string {
    const normalized = normalizeGeminiArgs(args)
    this.preferences.setItem(GEMINI_ARGS_KEY, normalized)
    return normalized
  }

  async listModels(forceRefresh = false): Promise<{ models: GeminiModelOption[]; cliAvailable: boolean }> {
    const now = Date.now()
    if (!forceRefresh && this.cachedModels && now - this.cachedAt < MODEL_LIST_CACHE_TTL_MS) {
      return { models: this.cachedModels, cliAvailable: this.cliAvailable }
    }
    try {
      const cmd = process.platform === 'win32' ? 'cmd.exe' : 'gemini'
      const args = process.platform === 'win32' ? ['/d', '/s', '/c', 'gemini --list-models'] : ['--list-models']
      const { stdout } = await execFileAsync(cmd, args, {
        timeout: 12_000,
        windowsHide: true,
        maxBuffer: 512 * 1024
      })
      const parsed = parseGeminiModelList(stdout)
      this.cachedModels = parsed
      this.cachedAt = now
      this.cliAvailable = true
      return { models: parsed, cliAvailable: true }
    } catch {
      this.cachedModels = [...BUILTIN_GEMINI_MODELS]
      this.cachedAt = now
      this.cliAvailable = false
      return { models: this.cachedModels, cliAvailable: false }
    }
  }

  async getStatus(forceRefresh = false): Promise<GeminiStatus> {
    const { apiKey, baseUrl } = readApiConfig()
    const { models, cliAvailable } = await this.listModels(forceRefresh)
    const defaultModel = this.getDefaultModel()
    const defaultArgs = this.getDefaultArgs()
    const mergedModels = models.some((m) => m.id === defaultModel)
      ? models
      : [...models, { id: defaultModel, label: defaultModel, description: '自定义模型' }]
    return {
      configured: Boolean(apiKey),
      baseUrl,
      defaultModel,
      defaultArgs,
      models: mergedModels,
      hasApiKey: Boolean(apiKey),
      cliAvailable
    }
  }

  async chat(request: GeminiChatRequest): Promise<GeminiChatResponse> {
    const { apiKey, baseUrl } = readApiConfig()
    if (!apiKey) {
      throw new Error('未检测到 GEMINI_API_KEY 或 GOOGLE_API_KEY 环境变量，请先配置后再使用直连 API')
    }
    if (!Array.isArray(request?.messages) || !request.messages.length) {
      throw new Error('消息不能为空')
    }
    const sanitized = request.messages
      .filter((m) => m && (m.role === 'user' || m.role === 'model') && typeof m.text === 'string' && m.text.trim())
      .slice(-30)
      .map((m) => ({
        role: m.role,
        parts: [{ text: m.text.slice(0, 32_000) }]
      }))
    if (!sanitized.length) {
      throw new Error('请输入有效的问题内容')
    }

    const { models } = await this.listModels(false)
    const selected = request.model?.trim() ? normalizeGeminiModel(request.model) : this.getDefaultModel()
    const targetModel = resolveApiGeminiModel(selected, models)
    const url = buildGenerateContentUrl(baseUrl, targetModel)

    const body: Record<string, unknown> = { contents: sanitized }
    if (request.systemPrompt?.trim()) {
      body['systemInstruction'] = {
        parts: [{ text: request.systemPrompt.trim().slice(0, 8000) }]
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      const rawText = await response.text()
      let payload: unknown = null
      try { payload = rawText ? JSON.parse(rawText) : null } catch { /* non-json error body */ }
      if (!response.ok) {
        const message = (payload as { error?: { message?: string } } | null)?.error?.message
          || rawText.slice(0, 300)
          || `HTTP ${response.status}`
        throw new Error(`Gemini API 请求失败 (${response.status}): ${message}`)
      }
      const text = extractResponseText(payload)
      if (!text) {
        throw new Error('Gemini API 返回内容为空，请稍后重试或切换模型')
      }
      return {
        model: targetModel,
        text,
        usage: extractUsage(payload)
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('Gemini API 请求超时，请稍后重试', { cause: error })
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

export function registerGeminiIpc(preferences: Preferences): GeminiService {
  const service = new GeminiService(preferences)
  ipcMain.handle('gemini:status', (_event, forceRefresh = false) => service.getStatus(Boolean(forceRefresh)))
  ipcMain.handle('gemini:list-models', (_event, forceRefresh = false) => service.listModels(Boolean(forceRefresh)))
  ipcMain.handle('gemini:set-model', (_event, model: string) => service.setDefaultModel(model || DEFAULT_GEMINI_MODEL))
  ipcMain.handle('gemini:set-args', (_event, args: string) => service.setDefaultArgs(args || ''))
  ipcMain.handle('gemini:chat', (_event, request: GeminiChatRequest) => service.chat(request))
  return service
}
