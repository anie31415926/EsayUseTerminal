import type { TerminalController } from '../terminal/TerminalController'
import type { TerminalSession } from '../terminal/TerminalSession'
import { waitForSession } from '../terminal/SessionWait'
import type { InjectionPack } from './types'

const READY_TIMEOUT_MS = 45000
const OUTPUT_SETTLE_MS = 150
const PASTE_SETTLE_MS = 250
const injecting = new WeakSet<TerminalSession>()
const creating = new WeakMap<TerminalController, Promise<string>>()

export interface PackLaunchOptions {
  targetSessionId?: string
  directInput?: boolean
  signal?: AbortSignal
  onProgress?: (message: string) => void
  onError?: (message: string) => void
}
export type PackLaunchResult = 'success' | 'failed' | 'cancelled' | 'ignored'

function cursorPrefix(session: TerminalSession): string {
  const buffer = session.term.buffer.active
  let index = buffer.baseY + buffer.cursorY
  let line = buffer.getLine(index)
  let prefix = line?.translateToString(true, 0, buffer.cursorX) ?? ''
  while (line?.isWrapped && index > 0) {
    line = buffer.getLine(--index)
    prefix = (line?.translateToString(false) ?? '') + prefix
  }
  return prefix
}

function screenMatchesPattern(session: TerminalSession, pattern: RegExp): boolean {
  if (pattern.test(cursorPrefix(session))) return true
  const buffer = session.term.buffer.active
  const start = Math.max(0, buffer.baseY)
  const end = Math.min(buffer.length, start + session.term.rows)
  for (let i = start; i < end; i++) {
    const line = buffer.getLine(i)?.translateToString(true) ?? ''
    if (line && pattern.test(line)) return true
  }
  return false
}

function shellReady(session: TerminalSession): boolean {
  const buffer = session.term.buffer.active
  let index = buffer.baseY + buffer.cursorY
  let prefix = cursorPrefix(session)
  // Check the entire editable line, including text to the right of the cursor.
  prefix += buffer.getLine(index)?.translateToString(true, buffer.cursorX) ?? ''
  while (buffer.getLine(index + 1)?.isWrapped) prefix += buffer.getLine(++index)?.translateToString(true) ?? ''
  if (/(?:powershell|pwsh)(?:\.exe)?$/i.test(session.shellPath)) return /^PS .*>\s*$/.test(prefix)
  if (/(?:^|[\\/])cmd(?:\.exe)?$/i.test(session.shellPath)) return /^[A-Z]:\\.*>\s*$/i.test(prefix)
  return /[$#%>❯]\s*$/.test(prefix)
}

export async function launchPack(controller: TerminalController, shellPath: string, pack: InjectionPack, workspaceCwd = '', options: PackLaunchOptions = {}): Promise<PackLaunchResult> {
  const { signal, onProgress, onError } = options
  const initialFocus = document.activeElement
  if (signal?.aborted) return 'cancelled'
  try {
    if (pack.launchCommand && /[\r\n]/.test(pack.launchCommand)) throw new Error('内容包启动命令必须是单行命令')
    if (pack.launchCommand && pack.injectText && !pack.inputReadyPattern) throw new Error('内容包缺少输入就绪标识，未发送启动命令')
    if (pack.inputReadyPattern) new RegExp(pack.inputReadyPattern)
  } catch (error) {
    onError?.(error instanceof Error ? error.message : String(error))
    return 'failed'
  }
  let session = options.targetSessionId ? controller.all().find((item) => item.ptyId === options.targetSessionId) : controller.active()
  if (options.targetSessionId && (!session || session.isExited())) { onError?.('目标标签已关闭或退出，未发送内容包'); return 'failed' }
  if (!session || session.isExited()) {
    let pending = creating.get(controller)
    if (pending) return 'ignored'
    pending = controller.create(pack.shell || shellPath || undefined, workspaceCwd || pack.cwd || undefined)
    creating.set(controller, pending)
    try {
      const id = await pending
      session = controller.all().find((item) => item.ptyId === id)
    } finally { creating.delete(controller) }
  }
  if (!session) { onError?.('无法启动终端，未注入内容包'); return 'failed' }
  if (signal?.aborted) return 'cancelled'
  if (injecting.has(session)) return 'ignored'
  if (!pack.launchCommand && session.supportsDraftTransfer()) pack = { ...pack, inputTransport: 'codex-editor' }
  injecting.add(session)
  const id = session.ptyId
  const timeoutMs = pack.readyTimeoutMs ?? READY_TIMEOUT_MS
  try {
    const isGeminiPack = Boolean(pack.launchCommand && /^gemini(?:\s|$)/i.test(pack.launchCommand.trim()))
    const pattern = pack.inputReadyPattern ? new RegExp(pack.inputReadyPattern) : isGeminiPack ? /(?:Type your message|^\s*[>›❯*]\s*$)/ : null
    const applicationReady = () => (pack.inputTransport === 'codex-editor' && session.supportsDraftTransfer()) || (isGeminiPack && session.isGeminiActive())
    const existingCodex = applicationReady()
    if (pack.launchCommand && !existingCodex) {
      onProgress?.('等待原标签输入就绪')
      await waitForSession(session, {
        ready: () => shellReady(session) || applicationReady(), delayMs: OUTPUT_SETTLE_MS, timeoutMs, signal,
        timeoutMessage: '等待当前标签输入就绪超时；请先返回空闲命令行或 Codex / Gemini 输入区，未发送启动命令'
      })
      if (!applicationReady()) {
        onProgress?.('正在启动应用')
        session.term.paste(pack.launchCommand)
        const launchResult = await waitForSession(session, {
          delayMs: PASTE_SETTLE_MS, timeoutMs, acceptManualSubmit: true, signal,
          timeoutMessage: '等待启动命令粘贴完成超时'
        })
        if (launchResult === 'ready') window.spark.write(id, '\r')
      }
    }

    if (pack.injectText) {
      // Only a fresh application launch needs the startup guard. An established
      // Codex composer accepts a complete draft while working, without an idle OSC.
      const shellPrefix = cursorPrefix(session)
      const editingShellLine = /(?:powershell|pwsh)(?:\.exe)?$/i.test(session.shellPath)
        ? /^PS .*>/.test(shellPrefix)
        : /(?:^|[\\/])cmd(?:\.exe)?$/i.test(session.shellPath)
          ? /^[A-Z]:\\.*>/i.test(shellPrefix)
          : false
      if (!existingCodex && !(options.directInput && session.term.modes.bracketedPasteMode && !editingShellLine)) {
        onProgress?.('等待应用输入区')
        const ready = () => pack.inputTransport === 'codex-editor'
          ? session.isDraftInputReady()
          : pack.launchCommand
            ? session.term.modes.bracketedPasteMode && (!pattern || screenMatchesPattern(session, pattern))
            : shellReady(session)
        await waitForSession(session, {
          ready, delayMs: (pack.inputTransport === 'codex-editor' || isGeminiPack) ? 500 : OUTPUT_SETTLE_MS, timeoutMs, signal,
          timeoutMessage: '等待应用启动输入区超时，未注入文本'
        })
      }
      if (!session.term.modes.bracketedPasteMode && /[\r\n]/.test(pack.injectText)) {
        throw new Error('当前应用未启用整段粘贴，未注入多行文本')
      }
      onProgress?.('正在传输完整草稿')
      if (pack.inputTransport === 'codex-editor') await session.replaceInputDraft(pack.injectText, timeoutMs, signal)
      else session.term.paste(pack.injectText)
      if (pack.autoSubmit !== false) {
        onProgress?.('等待发送')
        // Keep Enter outside the paste so the application submits one complete prompt.
        const submitResult = pack.inputTransport === 'codex-editor' ? 'ready' : await waitForSession(session, {
          delayMs: isGeminiPack ? 400 : PASTE_SETTLE_MS, timeoutMs, acceptManualSubmit: true, signal,
          timeoutMessage: '等待内容包粘贴完成超时'
        })
        if (signal?.aborted || session.isExited()) throw new Error('已取消内容包发送；请检查当前草稿')
        if (submitResult === 'ready') window.spark.write(id, '\r')
      }
    }
    if (pack.inputEditor) session.enableInputEditor()
    if (controller.active() === session && (document.activeElement === initialFocus || document.activeElement === document.body || document.activeElement === session.term.textarea)) session.focus()
    return 'success'
  } catch (error) {
    console.error('[pack]', error)
    if (onError) onError(error instanceof Error ? error.message : String(error))
    else if (controller.all().includes(session) && !session.isExited()) {
      session.term.writeln(`\r\n\x1b[31m[内容包] ${(error as Error).message}\x1b[0m`)
    }
    return signal?.aborted ? 'cancelled' : 'failed'
  } finally { injecting.delete(session) }
}
