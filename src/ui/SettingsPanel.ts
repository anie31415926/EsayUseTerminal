import { themeManager } from '../core/ThemeManager'
import { bus } from '../core/EventBus'
import { FONT_MIN, FONT_MAX } from '../terminal/TerminalSession'
import { registerShortcut } from '../shortcuts'
import { preferences } from '../core/preferences'
import { BUILTIN_GEMINI_MODELS, GEMINI_MODEL_KEY, normalizeGeminiModel, type GeminiModelOption } from '../shared/gemini'

export interface SettingsAccess {
  getFontSize: () => number
  setFontSize: (size: number) => void
  onOpenShortcuts?: () => void
}

/**
 * 设置面板：字号滑杆 + 主题切换。从状态栏齿轮打开，点外部关闭。
 * 字号改动即时生效并持久化（localStorage），主题切换立即应用整窗配色。
 */
export class SettingsPanel {
  private el: HTMLDivElement
  private open = false
  private access: SettingsAccess
  private fontSlider: HTMLInputElement
  private fontValue: HTMLSpanElement
  private themeSelect: HTMLSelectElement
  private geminiModelSelect: HTMLSelectElement
  private geminiRefreshBtn: HTMLButtonElement
  private geminiModels: GeminiModelOption[] = [...BUILTIN_GEMINI_MODELS]
  private anchor: HTMLElement | null = null
  private previousFocus: HTMLElement | null = null

  constructor(access: SettingsAccess) {
    this.access = access
    this.el = document.createElement('div')
    this.el.className = 'settings-panel'
    this.el.style.display = 'none'
    document.body.appendChild(this.el)

    // -- 字号行
    const fontRow = document.createElement('div')
    fontRow.className = 'settings-row'
    this.fontValue = document.createElement('span')
    this.fontValue.className = 'settings-value'
    this.fontSlider = document.createElement('input')
    this.fontSlider.type = 'range'
    this.fontSlider.min = String(FONT_MIN)
    this.fontSlider.max = String(FONT_MAX)
    this.fontSlider.step = '1'
    this.fontSlider.className = 'settings-slider'
    this.fontSlider.setAttribute('aria-label', '字号')
    this.fontSlider.addEventListener('input', () => {
      const n = Number(this.fontSlider.value)
      this.access.setFontSize(n)
      this.fontValue.textContent = String(n)
    })
    fontRow.appendChild(this.labelWith('字号', this.fontValue))
    fontRow.appendChild(this.fontSlider)

    // -- 主题行
    const themeRow = document.createElement('div')
    themeRow.className = 'settings-row'
    this.themeSelect = document.createElement('select')
    this.themeSelect.className = 'settings-select'
    this.themeSelect.setAttribute('aria-label', '主题')
    for (const t of themeManager.list()) {
      const opt = document.createElement('option')
      opt.value = t.id
      opt.textContent = t.label
      this.themeSelect.appendChild(opt)
    }
    this.themeSelect.addEventListener('change', () => {
      if (themeManager.applyById(this.themeSelect.value)) {
        bus.emit('theme:changed', { id: this.themeSelect.value })
      }
    })
    themeRow.appendChild(this.labelWith('主题'))
    themeRow.appendChild(this.themeSelect)

    // -- Gemini 默认模型行
    const geminiRow = document.createElement('div')
    geminiRow.className = 'settings-row'
    this.geminiRefreshBtn = document.createElement('button')
    this.geminiRefreshBtn.type = 'button'
    this.geminiRefreshBtn.className = 'settings-mini-btn'
    this.geminiRefreshBtn.title = '从本机 gemini CLI 刷新可用模型列表'
    this.geminiRefreshBtn.textContent = '刷新'
    this.geminiRefreshBtn.addEventListener('click', () => { void this.loadGeminiModels(true) })
    this.geminiModelSelect = document.createElement('select')
    this.geminiModelSelect.className = 'settings-select'
    this.geminiModelSelect.setAttribute('aria-label', 'Gemini 默认模型')
    this.geminiModelSelect.addEventListener('change', () => {
      const next = normalizeGeminiModel(this.geminiModelSelect.value)
      if (window.spark.gemini?.setModel) {
        void window.spark.gemini.setModel(next).then((saved) => bus.emit('gemini:model-changed', { model: saved })).catch(() => {})
      } else {
        try { preferences.setItem(GEMINI_MODEL_KEY, next) } catch { /* ignore */ }
        bus.emit('gemini:model-changed', { model: next })
      }
    })
    geminiRow.appendChild(this.labelWith('Gemini 默认模型', this.geminiRefreshBtn))
    geminiRow.appendChild(this.geminiModelSelect)
    this.renderGeminiModels()
    window.spark?.preferences?.onChange?.((key) => { if (key === GEMINI_MODEL_KEY) this.renderGeminiModels() })
    bus.on('gemini:model-changed', () => this.renderGeminiModels())

    const hint = document.createElement('div')
    hint.className = 'settings-hint'
    hint.textContent = '字号改动立即生效并自动保存 · Ctrl+滚轮 也可缩放'

    this.el.appendChild(fontRow)
    this.el.appendChild(themeRow)
    this.el.appendChild(geminiRow)
    this.el.appendChild(hint)
    if (access.onOpenShortcuts) {
      const shortcuts = document.createElement('button')
      shortcuts.className = 'settings-shortcuts'
      shortcuts.textContent = '查看全部快捷键'
      shortcuts.addEventListener('click', () => { this.close(); access.onOpenShortcuts?.() })
      this.el.appendChild(shortcuts)
    }

    // 点面板外关闭
    document.addEventListener('mousedown', (e) => {
      if (!this.open) return
      const target = e.target as Node
      const btn = document.getElementById('btn-settings')
      if (this.el.contains(target) || btn?.contains(target)) return
      this.close(false)
    })
    window.addEventListener('resize', () => this.position())
    bus.on('session:active', () => { if (this.open) this.sync() })
    registerShortcut('settings.close', {
      allowInEditable: true, priority: 20,
      when: (event) => this.open && event.target instanceof Node && (this.el.contains(event.target) || event.target === this.anchor),
      run: () => this.close()
    })
  }

  private labelWith(text: string, extra?: HTMLElement): HTMLDivElement {
    const label = document.createElement('div')
    label.className = 'settings-key'
    label.textContent = text
    const wrap = document.createElement('div')
    wrap.className = 'settings-key-wrap'
    wrap.appendChild(label)
    if (extra) wrap.appendChild(extra)
    return wrap
  }

  private renderGeminiModels() {
    const current = normalizeGeminiModel(preferences.getItem(GEMINI_MODEL_KEY))
    const list = this.geminiModels.some((m) => m.id === current)
      ? this.geminiModels
      : [...this.geminiModels, { id: current, label: current }]
    this.geminiModelSelect.replaceChildren()
    for (const model of list) {
      const opt = document.createElement('option')
      opt.value = model.id
      opt.textContent = model.label
      if (model.description) opt.title = model.description
      this.geminiModelSelect.appendChild(opt)
    }
    this.geminiModelSelect.value = current
  }

  private async loadGeminiModels(forceRefresh: boolean) {
    if (!window.spark.gemini?.listModels) return
    this.geminiRefreshBtn.disabled = true
    try {
      const { models } = await window.spark.gemini.listModels(forceRefresh)
      if (models.length) this.geminiModels = models
      this.renderGeminiModels()
    } catch { /* keep fallback list */ } finally {
      this.geminiRefreshBtn.disabled = false
    }
  }

  private sync() {
    const cur = this.access.getFontSize()
    this.fontSlider.value = String(cur)
    this.fontValue.textContent = String(cur)
    this.themeSelect.value = themeManager.current.id
    this.renderGeminiModels()
    void this.loadGeminiModels(false)
  }

  toggle(anchor: HTMLElement) {
    if (this.open) this.close()
    else {
      this.sync()
      this.open = true
      this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      this.anchor = anchor
      this.el.style.display = 'block'
      this.position()
      this.fontSlider.focus({ preventScroll: true })
    }
  }

  private position() {
    if (!this.open || !this.anchor) return
    const r = this.anchor.getBoundingClientRect()
    this.el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - this.el.offsetWidth - 8))}px`
    this.el.style.bottom = `${Math.max(8, Math.min(window.innerHeight - r.top + 6, window.innerHeight - this.el.offsetHeight - 8))}px`
  }

  private close(restoreFocus = true) {
    const ownedFocus = this.el.contains(document.activeElement) || document.activeElement === this.anchor
    this.open = false
    this.el.style.display = 'none'
    if (restoreFocus && ownedFocus && this.previousFocus?.isConnected) this.previousFocus.focus({ preventScroll: true })
  }
}
