import type { TerminalSession } from './TerminalSession'
import { bus } from '../core/EventBus'
import { observeInput } from './observeInput'

interface SessionWaitOptions {
  ready?: () => boolean
  delayMs: number
  timeoutMs: number
  timeoutMessage: string
  acceptManualSubmit?: boolean
  signal?: AbortSignal
}

/** Wait for a stable condition, independent of unrelated terminal redraws. */
export function waitForSession(session: TerminalSession, {
  ready = () => true, delayMs, timeoutMs, timeoutMessage, acceptManualSubmit = false, signal
}: SessionWaitOptions): Promise<'ready' | 'submitted'> {
  return new Promise((resolve, reject) => {
    let settled = false
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const disposers: (() => void)[] = []
    const finish = (result: 'ready' | 'submitted', error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(settleTimer)
      clearTimeout(timeout)
      for (const dispose of disposers) dispose()
      if (error) reject(error)
      else resolve(result)
    }
    const check = () => {
      if (settled) return
      if (!ready()) {
        clearTimeout(settleTimer)
        settleTimer = undefined
      } else if (settleTimer === undefined) {
        settleTimer = setTimeout(() => {
          settleTimer = undefined
          if (ready()) finish('ready')
        }, delayMs)
      }
    }
    const timeout = setTimeout(() => finish('ready', new Error(timeoutMessage)), timeoutMs)
    const parsed = session.term.onWriteParsed(check)
    disposers.push(() => parsed.dispose())
    const input = observeInput(session.term, (data) => {
      if (acceptManualSubmit && (data === '\r' || data === '\n')) finish('submitted')
      else if (data) finish('ready', new Error('检测到手动输入，已停止内容包自动操作；当前输入已保留'))
    })
    disposers.push(() => input.dispose())
    const abort = () => finish('ready', new Error('已取消内容包自动操作；当前输入已保留'))
    signal?.addEventListener('abort', abort, { once: true })
    disposers.push(() => signal?.removeEventListener('abort', abort))
    for (const event of ['session:closed', 'session:exited'] as const) {
      disposers.push(bus.on(event, ({ id }) => {
        if (id === session.ptyId) finish('ready', new Error('终端已关闭或进程已退出，已取消内容包注入'))
      }))
    }
    if (signal?.aborted) abort()
    else if (session.isExited()) finish('ready', new Error('终端进程已退出'))
    else check()
  })
}
