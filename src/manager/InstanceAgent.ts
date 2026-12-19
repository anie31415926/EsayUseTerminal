import { bus } from '../core/EventBus'
import type { TerminalController } from '../terminal/TerminalController'
import type { TerminalSession } from '../terminal/TerminalSession'
import { launchPack, type PackLaunchOptions, type PackLaunchResult } from '../presets/launch'
import type { InjectionPack } from '../presets/types'
import type { InstanceCommand, InstanceInitialization, InstanceResult } from '../shared/instances'

/** Execute remote actions through the same session and pack paths as local actions. */
export class InstanceAgent {
  private titles = new Map<string, string>()
  private abort?: AbortController
  private progress = ''
  private initialization?: InstanceInitialization
  private timer: ReturnType<typeof setInterval>
  private off: (() => void)[] = []

  constructor(private controller: TerminalController, private cwd: () => string) {
    this.off.push(
      bus.on('session:created', ({ id, title }) => { this.titles.set(id, title); this.publish() }),
      bus.on('session:title-changed', ({ id, title }) => { this.titles.set(id, title); this.publish() }),
      bus.on('session:closed', ({ id }) => { this.titles.delete(id); this.publish() }),
      bus.on('session:active', () => this.publish()),
      bus.on('session:exited', () => this.publish()),
      window.spark.instances.onCommand((command) => this.execute(command))
    )
    this.timer = setInterval(() => this.publish(), 1000)
    this.publish()
  }

  private publish() {
    const session = this.controller.active()
    window.spark.instances.report({
      activeSessionId: session?.ptyId ?? '', cwd: session?.cwd || this.cwd(),
      sessions: this.controller.all().slice(0, 200).map((item) => ({ id: item.ptyId, title: (document.querySelector(`.tab[data-id="${CSS.escape(item.ptyId)}"] .tab-title`)?.textContent || this.titles.get(item.ptyId) || '终端').slice(0, 200), shell: item.shellPath, cwd: item.cwd, preview: this.preview(item), exited: item.isExited() })),
      preview: session ? this.preview(session) : '', busy: !!this.abort, progress: this.progress.slice(0, 300), initialization: this.initialization
    })
  }

  async initialize(pack: InjectionPack, run: (options: PackLaunchOptions) => Promise<PackLaunchResult>, options: PackLaunchOptions): Promise<PackLaunchResult> {
    if (this.abort) return 'ignored'
    const abort = new AbortController()
    this.abort = abort
    const cancel = () => abort.abort()
    options.signal?.addEventListener('abort', cancel, { once: true })
    if (options.signal?.aborted) abort.abort()
    const packName = pack.name
    this.initialization = { state: 'running', packName, message: '准备初始化' }
    this.publish()
    let error = ''
    try {
      const result = await run({
        ...options, signal: abort.signal,
        onProgress: (message) => { this.progress = message; this.initialization!.message = message; this.publish(); options.onProgress?.(message) },
        onError: (message) => { error = message.slice(0, 2000); options.onError?.(message) }
      })
      this.initialization = {
        state: result === 'success' ? 'success' : result === 'cancelled' ? 'cancelled' : 'failed', packName,
        message: result === 'success' ? pack.autoSubmit === false ? '初始化已填入，未自动提交' : '初始化完成' : error || (result === 'cancelled' ? '初始化已取消，请检查终端草稿' : '初始化未完成，请检查终端')
      }
      return result
    } catch (error) {
      this.initialization = { state: 'failed', packName, message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) }
      throw error
    } finally {
      options.signal?.removeEventListener('abort', cancel)
      this.abort = undefined; this.progress = ''; this.publish()
    }
  }

  private preview(session: TerminalSession) {
    const buffer = session.term.buffer.active
    const lines: string[] = []
    for (let i = Math.max(0, buffer.baseY + buffer.cursorY - 7); i <= buffer.baseY + buffer.cursorY; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    return lines.join('\n').trim().slice(-2000)
  }

  private async execute(command: InstanceCommand): Promise<InstanceResult> {
    if (command.type === 'cancel') {
      this.abort?.abort()
      return { ok: true, message: '已停止后续发送；已送入终端的内容无法撤回' }
    }
    if (command.type === 'focus') {
      if (command.sessionId && !this.controller.all().some((session) => session.ptyId === command.sessionId)) return { ok: false, message: '目标标签已关闭' }
      if (command.sessionId) this.controller.activate(command.sessionId)
      return { ok: true, message: '已切换到目标标签' }
    }
    if (command.type !== 'send' && command.type !== 'pack') return { ok: false, message: '不支持的终端操作' }
    if (this.abort) return { ok: false, message: '此实例仍在处理上一条管理器操作' }
    const session = this.controller.all().find((item) => item.ptyId === command.sessionId)
    if (!session || session.isExited()) return { ok: false, message: '目标标签已关闭或退出，未发送' }
    this.abort = new AbortController()
    let error = ''
    try {
      const pack = command.type === 'pack' ? { ...command.pack } : {
        id: 'manager-text', name: '广播文本', injectText: command.text, autoSubmit: command.submit,
        inputTransport: session.supportsDraftTransfer() ? 'codex-editor' as const : 'paste' as const
      }
      const result = await launchPack(this.controller, session.shellPath, pack, this.cwd(), {
        targetSessionId: command.sessionId, directInput: command.type === 'send' || !pack.launchCommand, signal: this.abort.signal,
        onProgress: (value) => { this.progress = value; this.publish() },
        onError: (value) => { error = value }
      })
      return { ok: result === 'success', message: result === 'success' ? (pack.autoSubmit === false ? '已填入终端，未提交' : '已送入终端并提交') : error || (result === 'ignored' ? '该标签已有内容包任务，未重复发送' : '已停止后续发送，请检查终端草稿') }
    } finally { this.abort = undefined; this.progress = ''; this.publish() }
  }

  dispose() { this.abort?.abort(); clearInterval(this.timer); for (const off of this.off) off() }
}
