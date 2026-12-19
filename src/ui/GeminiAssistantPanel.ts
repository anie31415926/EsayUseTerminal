import { bus } from '../core/EventBus'
import { preferences } from '../core/preferences'
import {
  BUILTIN_GEMINI_MODELS,
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODEL_KEY,
  normalizeGeminiModel,
  type GeminiChatMessage,
  type GeminiModelOption
} from '../shared/gemini'
import { registerShortcut } from '../shortcuts'

export interface GeminiAssistantHost {
  insertToTerminal: (command: string, execute?: boolean) => void
  onModelChanged?: (model: string) => void
}

/**
 * 终端内直连 Gemini API 的轻量助手面板：
 * - 支持切换/刷新默认 Gemini 模型（选择后自动保存为默认模型，同步到终端 CLI 与所有窗口）
 * - 支持多轮对话、清空上下文、提取代码块一键粘贴/执行到当前终端
 */
export class GeminiAssistantPanel {
  private el: HTMLElement
  private open = false
  private busy = false
  private messages: GeminiChatMessage[] = []
  private models: GeminiModelOption[] = [...BUILTIN_GEMINI_MODELS]
  private selectedModel = DEFAULT_GEMINI_MODEL
  private modelSelect: HTMLSelectElement
  private statusEl: HTMLDivElement
  private historyEl: HTMLDivElement
  private inputEl: HTMLTextAreaElement
  private sendBtn: HTMLButtonElement
  private clearBtn: HTMLButtonElement
  private refreshBtn: HTMLButtonElement
  private offPref: (() => void) | null = null
  private offShortcut: (() => void) | null = null
  private anchor: HTMLElement | null = null
  private previousFocus: HTMLElement | null = null

  constructor(private host: GeminiAssistantHost) {
    this.selectedModel = normalizeGeminiModel(preferences.getItem(GEMINI_MODEL_KEY))

    this.el = document.createElement('section')
    this.el.className = 'gemini-panel'
    this.el.setAttribute('aria-label', 'Gemini 助手')
    this.el.style.display = 'none'

    // Header
    const header = document.createElement('div')
    header.className = 'gemini-panel-header'
    const title = document.createElement('span')
    title.className = 'gemini-panel-title'
    title.textContent = '✦ Gemini 助手'

    const controls = document.createElement('div')
    controls.className = 'gemini-panel-controls'

    this.modelSelect = document.createElement('select')
    this.modelSelect.className = 'gemini-model-select'
    this.modelSelect.setAttribute('aria-label', 'Gemini 默认模型')
    this.modelSelect.addEventListener('change', () => {
      void this.selectModel(this.modelSelect.value)
    })

    this.refreshBtn = document.createElement('button')
    this.refreshBtn.type = 'button'
    this.refreshBtn.className = 'gemini-icon-btn'
    this.refreshBtn.title = '刷新可用 Gemini 模型列表'
    this.refreshBtn.textContent = '↻'
    this.refreshBtn.addEventListener('click', () => {
      void this.refreshStatus(true)
    })

    this.clearBtn = document.createElement('button')
    this.clearBtn.type = 'button'
    this.clearBtn.className = 'gemini-icon-btn'
    this.clearBtn.title = '清空对话'
    this.clearBtn.textContent = '清空'
    this.clearBtn.addEventListener('click', () => {
      this.messages = []
      this.renderMessages()
      this.inputEl.focus()
    })

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'gemini-icon-btn'
    closeBtn.title = '关闭 Gemini 助手'
    closeBtn.textContent = '✕'
    closeBtn.addEventListener('click', () => this.close())

    controls.append(this.modelSelect, this.refreshBtn, this.clearBtn, closeBtn)
    header.append(title, controls)

    this.statusEl = document.createElement('div')
    this.statusEl.className = 'gemini-panel-status'
    this.statusEl.textContent = '选择模型后将保存为终端默认 Gemini 模型'

    this.historyEl = document.createElement('div')
    this.historyEl.className = 'gemini-panel-history'

    const composer = document.createElement('div')
    composer.className = 'gemini-panel-composer'
    this.inputEl = document.createElement('textarea')
    this.inputEl.className = 'gemini-panel-input'
    this.inputEl.placeholder = '向 Gemini 提问（Enter 发送，Shift+Enter 换行）...'
    this.inputEl.rows = 3
    this.inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        void this.send()
      }
    })

    this.sendBtn = document.createElement('button')
    this.sendBtn.type = 'button'
    this.sendBtn.className = 'gemini-send-btn'
    this.sendBtn.textContent = '发送'
    this.sendBtn.addEventListener('click', () => {
      void this.send()
    })

    composer.append(this.inputEl, this.sendBtn)
    this.el.append(header, this.statusEl, this.historyEl, composer)
    document.body.appendChild(this.el)

    this.renderModelOptions()
    this.renderMessages()

    this.offPref = window.spark?.preferences?.onChange?.((key) => {
      if (key !== GEMINI_MODEL_KEY) return
      this.selectedModel = normalizeGeminiModel(preferences.getItem(GEMINI_MODEL_KEY))
      this.renderModelOptions()
      this.host.onModelChanged?.(this.selectedModel)
    }) ?? null

    this.offShortcut = registerShortcut('gemini.close', {
      allowInEditable: true,
      priority: 20,
      when: (event) => this.open && event.target instanceof Node && (this.el.contains(event.target) || event.target === this.anchor),
      run: () => this.close()
    })

    void this.refreshStatus(false)
  }

  getModel(): string {
    return this.selectedModel
  }

  async selectModel(model: string) {
    const normalized = normalizeGeminiModel(model)
    this.selectedModel = normalized
    try {
      if (window.spark.gemini?.setModel) {
        this.selectedModel = await window.spark.gemini.setModel(normalized)
      } else {
        preferences.setItem(GEMINI_MODEL_KEY, normalized)
      }
    } catch {
      try { preferences.setItem(GEMINI_MODEL_KEY, normalized) } catch { /* ignore */ }
    }
    this.renderModelOptions()
    this.host.onModelChanged?.(this.selectedModel)
    bus.emit('gemini:model-changed', { model: this.selectedModel })
  }

  async refreshStatus(forceRefresh = false) {
    if (!window.spark.gemini?.status) return
    this.refreshBtn.disabled = true
    try {
      const status = await window.spark.gemini.status(forceRefresh)
      this.models = status.models.length ? status.models : [...BUILTIN_GEMINI_MODELS]
      this.selectedModel = normalizeGeminiModel(status.defaultModel)
      this.renderModelOptions()
      this.host.onModelChanged?.(this.selectedModel)
      if (!status.hasApiKey) {
        this.statusEl.textContent = `未检测到 GEMINI_API_KEY（CLI ${status.cliAvailable ? '可用' : '未检测到'}）· 所选模型仍会作为 gemini CLI 默认模型`
      } else {
        this.statusEl.textContent = `直连 API 已就绪 · 默认模型：${this.selectedModel}`
      }
    } catch (error) {
      this.statusEl.textContent = `读取 Gemini 状态失败：${error instanceof Error ? error.message : String(error)}`
    } finally {
      this.refreshBtn.disabled = false
    }
  }

  toggle(anchor?: HTMLElement) {
    if (this.open) this.close()
    else {
      this.open = true
      this.anchor = anchor ?? null
      this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      this.el.style.display = 'flex'
      void this.refreshStatus(false)
      this.inputEl.focus({ preventScroll: true })
    }
  }

  close(restoreFocus = true) {
    if (!this.open) return
    const ownedFocus = this.el.contains(document.activeElement) || document.activeElement === this.anchor
    this.open = false
    this.el.style.display = 'none'
    if (restoreFocus && ownedFocus && this.previousFocus?.isConnected) {
      this.previousFocus.focus({ preventScroll: true })
    }
  }

  private renderModelOptions() {
    const list = this.models.some((m) => m.id === this.selectedModel)
      ? this.models
      : [...this.models, { id: this.selectedModel, label: this.selectedModel }]
    this.modelSelect.replaceChildren()
    for (const model of list) {
      const opt = document.createElement('option')
      opt.value = model.id
      opt.textContent = model.label
      if (model.description) opt.title = model.description
      this.modelSelect.appendChild(opt)
    }
    this.modelSelect.value = this.selectedModel
  }

  private renderMessages() {
    this.historyEl.replaceChildren()
    if (!this.messages.length) {
      const empty = document.createElement('div')
      empty.className = 'gemini-empty'
      empty.textContent = '输入问题即可直连当前所选 Gemini 模型；也可以在顶部切换默认模型（同时作用于终端 gemini CLI 与本面板）。'
      this.historyEl.appendChild(empty)
      return
    }
    for (const msg of this.messages) {
      const card = document.createElement('div')
      card.className = `gemini-msg gemini-msg-${msg.role}`
      const role = document.createElement('div')
      role.className = 'gemini-msg-role'
      role.textContent = msg.role === 'user' ? '你' : 'Gemini'
      const body = document.createElement('pre')
      body.className = 'gemini-msg-body'
      body.textContent = msg.text
      card.append(role, body)

      if (msg.role === 'model') {
        const snippet = extractFirstCommand(msg.text)
        const actions = document.createElement('div')
        actions.className = 'gemini-msg-actions'
        const copyBtn = document.createElement('button')
        copyBtn.type = 'button'
        copyBtn.textContent = '复制'
        copyBtn.addEventListener('click', () => {
          void navigator.clipboard.writeText(msg.text).catch(() => {})
        })
        actions.appendChild(copyBtn)
        if (snippet) {
          const pasteBtn = document.createElement('button')
          pasteBtn.type = 'button'
          pasteBtn.textContent = '填入终端'
          pasteBtn.title = snippet
          pasteBtn.addEventListener('click', () => this.host.insertToTerminal(snippet, false))
          actions.appendChild(pasteBtn)
        }
        card.appendChild(actions)
      }
      this.historyEl.appendChild(card)
    }
    this.historyEl.scrollTop = this.historyEl.scrollHeight
  }

  private async send() {
    if (this.busy) return
    const text = this.inputEl.value.trim()
    if (!text) return
    if (!window.spark.gemini?.chat) {
      this.statusEl.textContent = '当前环境未启用 Gemini API 通道'
      return
    }
    this.busy = true
    this.sendBtn.disabled = true
    this.inputEl.value = ''
    this.messages.push({ role: 'user', text })
    this.renderMessages()
    this.statusEl.textContent = `正在请求 Gemini (${this.selectedModel})...`
    try {
      const response = await window.spark.gemini.chat({
        model: this.selectedModel,
        messages: this.messages,
        systemPrompt: '你是 Spark Terminal 内置的 Gemini 助手。回答简洁、准确，优先给出可直接执行的终端命令并用代码块包裹。'
      })
      this.messages.push({ role: 'model', text: response.text })
      const tokens = response.usage?.totalTokens ? ` · ${response.usage.totalTokens} tokens` : ''
      this.statusEl.textContent = `模型：${response.model}${tokens}`
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.messages.push({ role: 'model', text: `[错误] ${msg}` })
      this.statusEl.textContent = msg
    } finally {
      this.busy = false
      this.sendBtn.disabled = false
      this.renderMessages()
      this.inputEl.focus()
    }
  }

  dispose() {
    this.offPref?.()
    this.offShortcut?.()
    this.el.remove()
  }
}

function extractFirstCommand(markdown: string): string {
  const match = /```(?:bash|sh|pwsh|powershell|cmd|zsh|shell)?\r?\n([\s\S]*?)```/i.exec(markdown)
  return match ? match[1].trim() : ''
}
