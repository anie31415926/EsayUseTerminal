import { bus } from '../core/EventBus'

/** 底部状态栏：shell 名、终端行列、缩放百分比 + 设置入口 */
export class StatusBar {
  private shellEl = document.getElementById('status-shell')!
  private dimEl = document.getElementById('status-dim')!
  private zoomEl = document.getElementById('status-zoom')!
  private geminiEl = document.getElementById('btn-gemini')

  setShell(name: string) { this.shellEl.textContent = name }
  setDim(cols: number, rows: number) { this.dimEl.textContent = `${cols} × ${rows}` }
  setZoom(factor: number) { this.zoomEl.textContent = `${Math.round(factor * 100)}%` }

  setGeminiModel(model: string) {
    if (!this.geminiEl) return
    const label = !model || model === 'auto' ? 'Auto' : model
    this.geminiEl.textContent = `✦ ${label}`
    this.geminiEl.title = `Gemini 助手 · 默认模型：${label}`
  }

  bind(onOpenSettings: () => void, onOpenGemini?: () => void) {
    bus.on('zoom:changed', ({ factor }) => this.setZoom(factor))
    bus.on('term:resize', ({ cols, rows }) => this.setDim(cols, rows))
    document.getElementById('btn-settings')!.onclick = onOpenSettings
    if (this.geminiEl && onOpenGemini) this.geminiEl.onclick = onOpenGemini
  }
}
