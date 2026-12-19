import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon } from '@xterm/addon-search'
import '@xterm/xterm/css/xterm.css'
import { themeManager } from '../core/ThemeManager'
import { preferences } from '../core/preferences'
import { bus } from '../core/EventBus'
import { shortcuts } from '../shortcuts'
import { SessionInput } from './SessionInput'
import { TerminalLayout } from './TerminalLayout'
import { NativeDraftEditor } from '../ui/NativeDraftEditor'
import { NativeDraftTransfer } from './NativeDraftTransfer'
import type { PtyCompatibility } from '../shared/pty'

export interface SessionOptions {
  shellPath?: string
}

const FONT_KEY = 'spark.fontSize'
const ZOOM_KEY = 'spark.zoom'
export const FONT_MIN = 8
export const FONT_MAX = 32

function loadNum(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = preferences.getItem(key)
    const v = raw == null ? NaN : Number(raw)
    if (!Number.isFinite(v)) return fallback
    return Math.min(max, Math.max(min, v))
  } catch {
    return fallback
  }
}

/**
 * TerminalSession —— 一个终端标签对应的完整会话。
 * 内部组合 xterm 渲染器 + node-pty 连接，对外只暴露 show/hide/dispose/setZoom。
 * 支持 adopt()：渲染进程热重载后，重新绑定主管里仍活着的 pty 会话。
 */
export class TerminalSession {
  readonly term: Terminal
  readonly fit: FitAddon
  readonly search: SearchAddon
  readonly host: HTMLDivElement
  shellPath: string
  cwd = ''

  ptyId = ''
  private unsubscribeData: (() => void) | null = null
  private unsubscribeExit: (() => void) | null = null
  private offTheme: (() => void) | null = null
  private baseFontSize: number
  private zoomFactor: number
  private exited = false
  private disposed = false
  private input: SessionInput
  private layout: TerminalLayout
  private draftEditor: NativeDraftEditor | null = null
  private draftTransfer: NativeDraftTransfer | null = null
  private offEdit: (() => void) | null = null
  private offEditClosed: (() => void) | null = null

  constructor(opts: SessionOptions = {}) {
    this.baseFontSize = loadNum(FONT_KEY, 13, FONT_MIN, FONT_MAX)
    this.zoomFactor = loadNum(ZOOM_KEY, 1, 0.5, 2.5)

    this.term = new Terminal({
      fontFamily: 'Cascadia Code, JetBrains Mono, Consolas, "Courier New", monospace',
      fontSize: Math.round(this.baseFontSize * this.zoomFactor),
      fontWeight: 400,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 50000,
      theme: themeManager.xtermTheme(),
      allowProposedApi: true,
      macOptionIsMeta: false
    })

    this.fit = new FitAddon()
    this.search = new SearchAddon()
    this.term.loadAddon(this.fit)
    this.term.loadAddon(new WebLinksAddon())
    this.term.loadAddon(this.search)

    // Keep xterm's DOM renderer: a damaged WebGL glyph atlas can garble text
    // without emitting context loss, especially while other GPU-heavy apps run.

    this.host = document.createElement('div')
    this.host.className = 'session-host'
    this.host.style.display = 'none'
    this.layout = new TerminalLayout(this.host, this.term, this.fit)
    this.input = new SessionInput(
      this.term, (data) => this.writeInput(data), () => !!this.ptyId && !this.exited,
      () => this.layout.schedule(),
      () => this.layout.followLatestOutput(),
      (text) => this.replaceInputDraft(text)
    )

    // 用户在终端里的输入 -> 写到 pty
    this.term.onData((data) => {
      if (this.ptyId && !this.exited && !this.disposed) window.spark.write(this.ptyId, data)
    })

    // 终端尺寸变化 -> 同步给 pty（必须，否则输出换行错乱）
    this.term.onResize(({ cols, rows }) => {
      if (this.ptyId) window.spark.resize(this.ptyId, cols, rows)
      bus.emit('term:resize', { id: this.ptyId, cols, rows })
    })

    // 终端标题（Windows 下 cmd/PowerShell 会通过 OSC 0/2 改窗口标题）
    this.term.onTitleChange((title) => {
      bus.emit('session:title-changed', { id: this.ptyId, title })
    })

    // 主题切换生效到已打开的实例
    this.offTheme = bus.on('theme:changed', () => {
      this.term.options.theme = themeManager.xtermTheme()
    })

    this.term.attachCustomKeyEventHandler((event) => {
      if (shortcuts.handle(event)) return false
      return !this.input.isSubmitting
    })

    this.shellPath = opts.shellPath ?? ''
  }

  /** 读剪贴板并粘贴：无权限/被拒时安静失败，不抛未处理 Promise */
  async pasteFromClipboard() {
    if (this.disposed || this.exited || this.input.isSubmitting) return
    try {
      if (await this.input.pasteScreenshot()) return
      const text = await navigator.clipboard.readText()
      if (text && !this.disposed && !this.exited && !this.input.isSubmitting) this.term.paste(text)
    } catch { /* 剪贴板不可用（无焦点 / 权限拒绝）时忽略 */ }
  }

  private async copyToClipboard(text: string) {
    try { await navigator.clipboard.writeText(text) } catch { /* 忽略 */ }
  }

  copySelection() {
    const selection = this.term.getSelection()
    if (selection) void this.copyToClipboard(selection)
  }

  copyOrInterrupt() {
    if (this.term.hasSelection()) this.copySelection()
    else this.writeInput('\x03')
  }

  private writeInput(data: string) {
    if (this.ptyId && !this.exited && !this.disposed) this.term.input(data, false)
  }

  undoInput() { if (this.input.isSubmitting) return; if (this.input.hasFocus()) this.input.undo(); else this.writeInput('\x1a') }
  redoInput() { if (this.input.isSubmitting) return; if (this.input.hasFocus()) this.input.redo(); else this.writeInput('\x19') }
  selectAllInput() {
    if (this.exited || this.input.isSubmitting) return
    if (this.input.supportsDraftEditor() && this.draftEditor) {
      if (this.draftEditor.selectNext()) this.writeInput('\x07')
    } else this.writeInput('\x01')
  }
  hasInputFocus() { return this.hasFocus() || this.input.hasFocus() }
  enableInputEditor() { this.input.enable(this.host.style.display !== 'none') }
  toggleInputEditor() { this.input.toggle() }
  supportsDraftTransfer() { return !this.exited && !this.disposed && this.input.supportsDraftEditor() && !!this.draftTransfer }
  isDraftInputReady() { return this.supportsDraftTransfer() && this.input.isDraftReady() }
  isGeminiActive() { return this.input.isGemini() }
  async replaceInputDraft(text: string, timeoutMs?: number, signal?: AbortSignal) {
    if (!this.input.supportsDraftEditor() || !this.draftTransfer || this.exited) {
      throw new Error('当前 Codex 未启用完整草稿接口，未注入内容；请使用本应用的 PowerShell 启动 Codex')
    }
    // Codex accepts external editing while working. Task-status OSC is not an input lock.
    await this.draftTransfer.replace(text, timeoutMs, signal)
  }

  async start(cwd?: string) {
    this.cwd = cwd || ''
    const { id, shellPath, cwd: actualCwd, windowsPty } = await window.spark.spawn({
      cols: this.term.cols || 80, rows: this.term.rows || 24,
      cwd, shell: this.shellPath || undefined
    })
    this.ptyId = id
    this.cwd = actualCwd || cwd || ''
    if (windowsPty) this.term.options.windowsPty = windowsPty
    // 采纳主进程实际选中的 shell：传空时会回退到候选列表第一个，
    // 不写回来会导致状态栏显示 "shell"、后续新标签也一直传空
    if (shellPath) this.shellPath = shellPath
    this.bindPty(id)
    this.openTerminal()
  }

  /** 渲染进程热重载后：接管主管里仍存在的 pty 会话，不重新 spawn */
  async adopt(ptyId: string, shellPath: string, compatibility: PtyCompatibility = {}) {
    this.ptyId = ptyId
    this.shellPath = shellPath
    if (compatibility.windowsPty) this.term.options.windowsPty = compatibility.windowsPty
    this.bindPty(ptyId)
    this.openTerminal()
    // 让 pty 立刻按当前视口回吐一屏内容（PowerShell/cmd 不会主动重绘）
    window.spark.resize(ptyId, this.term.cols, this.term.rows)
  }

  private bindPty(id: string) {
    this.unsubscribeData?.()
    this.unsubscribeExit?.()
    this.offEdit?.()
    this.offEditClosed?.()
    this.draftEditor?.dispose()
    this.draftTransfer?.dispose()
    if (window.spark.onEdit) {
      this.draftTransfer = new NativeDraftTransfer(this.term, (requestId, text) => window.spark.completeEdit(id, requestId, text))
      this.draftEditor = new NativeDraftEditor((requestId, text) => window.spark.completeEdit(id, requestId, text), () => {
        if (!this.exited && this.host.style.display !== 'none') this.term.focus()
      })
      this.offEdit = window.spark.onEdit(id, (request) => {
        if (!this.draftTransfer?.handleOpen(request)) this.draftEditor?.open(request, this.host.style.display !== 'none')
      })
      this.offEditClosed = window.spark.onEditClosed(id, (requestId) => {
        this.draftTransfer?.handleClose(requestId)
        this.draftEditor?.closeRequest(requestId)
      })
    }
    this.unsubscribeData = window.spark.onData(id, (data) => {
      if (!this.exited) this.layout.writeOutput(data)
    })
    this.unsubscribeExit = window.spark.onExit(id, () => {
      this.exited = true
      this.input.dispose()
      this.draftTransfer?.dispose()
      this.draftEditor?.dispose()
      this.term.write('\r\n\x1b[90m[进程已退出，标签可关闭]\x1b[0m\r\n')
      bus.emit('session:exited', { id })
    })
  }

  private openTerminal() {
    if (!this.term.element) {
      this.term.open(this.host)
      this.term.textarea?.addEventListener('focus', () => this.input.useTerminalFocus())
      this.term.textarea?.addEventListener('paste', (event) => {
        if (this.input.isSubmitting) { event.preventDefault(); event.stopImmediatePropagation() }
      }, true)
    }
    this.layout.schedule()
  }

  show() { this.host.style.display = 'block'; this.input.show(true); this.layout.schedule(); this.draftEditor?.show(true) }
  hide() { this.input.rememberFocus(); this.layout.schedule(); this.host.style.display = 'none'; this.input.show(false) }

  focus() { this.layout.schedule(); if (!this.input.focus()) this.term.focus() }
  hasFocus() { return document.activeElement === this.term.textarea }

  isExited() { return this.exited || this.disposed }

  /** 运行时改字号（独立于缩放），写入持久化 */
  setFontSize(size: number) {
    this.baseFontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(size)))
    try { preferences.setItem(FONT_KEY, String(this.baseFontSize)) } catch { /* 无痕模式忽略 */ }
    this.layout.setFontSize(Math.round(this.baseFontSize * this.zoomFactor))
  }
  getFontSize() { return this.baseFontSize }

  /** 滚轮/快捷键缩放：factor 1 = 100%，步进 0.1 */
  setZoom(factor: number) {
    this.zoomFactor = Math.min(2.5, Math.max(0.5, factor))
    try { preferences.setItem(ZOOM_KEY, String(this.zoomFactor)) } catch { /* 忽略 */ }
    this.layout.setFontSize(Math.round(this.baseFontSize * this.zoomFactor))
    bus.emit('zoom:changed', { factor: this.zoomFactor })
  }
  getZoom() { return this.zoomFactor }

  followLatestOutput() { this.layout.followLatestOutput() }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeData?.()
    this.unsubscribeExit?.()
    this.offTheme?.()
    this.offEdit?.()
    this.offEditClosed?.()
    this.draftEditor?.dispose()
    this.draftTransfer?.dispose()
    this.layout.dispose()
    this.input.dispose()
    // 已经退出的会话不能再 kill：ConPTY 会对已消失的控制台 fork 枚举进程的 agent，
    // 子进程里 AttachConsole 失败会往日志里扔一坨栈（功能无影响，纯噪音）
    if (this.ptyId && !this.exited) window.spark.kill(this.ptyId)
    try {
      this.term.dispose()
    } catch (err) {
      console.error('[session] term.dispose 失败：', err)
    }
    this.host.remove()
  }
}
