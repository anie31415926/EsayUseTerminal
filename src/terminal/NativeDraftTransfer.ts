import type { Terminal } from '@xterm/xterm'
import { observeInput } from './observeInput'

interface PendingTransfer {
  text: string
  id?: string
  returned: boolean
  saved: boolean
  suspended: boolean
  repainted: boolean
  finish: (error?: Error) => void
}

/** Transfers an entire draft through the application's editor file, not simulated keys. */
export class NativeDraftTransfer {
  private pending: PendingTransfer | null = null
  private disposed = false

  constructor(private term: Terminal, private complete: (id: string, text: string | null) => Promise<void>) {}

  replace(text: string, timeoutMs = 45000, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error('已取消草稿传输，未自动发送'))
    if (this.disposed) return Promise.reject(new Error('终端已关闭'))
    if (this.pending) return Promise.reject(new Error('已有草稿正在注入'))
    return new Promise((resolve, reject) => {
      let input: { dispose(): void } | undefined // eslint-disable-line prefer-const -- cleanup can run before Ctrl+G dispatch returns
      const abort = () => {
        finish(new Error('已取消草稿传输，未自动发送；请检查 Codex 输入区中的草稿'))
      }
      const finish = (error?: Error) => {
        if (this.pending !== pending) return
        this.pending = null
        clearTimeout(timer)
        parsed.dispose()
        suspend.dispose()
        input?.dispose()
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      }
      const pending: PendingTransfer = { text, returned: false, saved: false, suspended: false, repainted: false, finish }
      const timer = setTimeout(() => {
        if (pending.id && !pending.saved) void this.complete(pending.id, null).catch(() => {})
        const stage = !pending.id ? '未收到 Codex 外部编辑请求' : !pending.saved ? '未收到草稿保存确认' : !pending.returned ? '编辑辅助进程尚未关闭' : 'Codex 尚未恢复输入界面'
        finish(new Error(`等待 Codex 完整草稿注入超时（${stage}），未自动发送`))
      }, timeoutMs)
      // A title/old frame while the editor is opening is not a restored composer.
      // Track the mode handoff at parse time, including disable+enable in one batch.
      const suspend = this.term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
        if (params.includes(2004)) pending.suspended = true
        return false
      })
      const parsed = this.term.onWriteParsed(() => {
        // The helper has saved the file AND Codex has resumed its terminal UI.
        if (pending.id && pending.suspended && this.term.modes.bracketedPasteMode) pending.repainted = true
        if (pending.saved && pending.returned && pending.repainted) finish()
      })
      this.pending = pending
      this.term.input('\x07', false)
      if (this.pending !== pending) return
      input = observeInput(this.term, (data) => {
        if (data) finish(new Error('检测到手动输入，已取消草稿自动发送；请检查 Codex 输入区'))
      })
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  handleOpen(request: { id: string; text: string }): boolean {
    const pending = this.pending
    if (!pending || pending.id) return false
    pending.id = request.id
    if (request.text.length) {
      void this.complete(request.id, null).catch(() => {})
      pending.finish(new Error('Codex 输入区已有内容，未覆盖或发送；请处理原有草稿后重试'))
      return true
    }
    void this.complete(request.id, pending.text).then(() => {
      pending.saved = true
      if (pending.returned && pending.repainted) pending.finish()
    }, (error) => pending.finish(error instanceof Error ? error : new Error(String(error))))
    return true
  }

  handleClose(id: string) {
    const pending = this.pending
    if (pending?.id === id) {
      pending.returned = true
      if (pending.saved && pending.repainted) pending.finish()
    }
  }

  dispose() {
    this.disposed = true
    const pending = this.pending
    if (pending?.id && !pending.saved) void this.complete(pending.id, null).catch(() => {})
    pending?.finish(new Error('终端已关闭，已取消草稿注入'))
  }
}
