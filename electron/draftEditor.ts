import { app } from 'electron'
import { createServer, type Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_DRAFT_BYTES } from './draftEditorClient'
export { runDraftEditorHelper } from './draftEditorClient'

const maxBytes = MAX_DRAFT_BYTES

/** A session-local editor transport. Only text crosses IPC; the helper owns Codex's file. */
export class DraftEditorBridge {
  readonly pipe = `\\\\.\\pipe\\spark-draft-${randomUUID()}`
  private server = createServer((socket) => this.accept(socket))
  private sockets = new Set<Socket>()
  private pending = new Map<string, Socket>()
  private saving = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
  private disposed = false

  constructor(private onOpen: (request: { id: string; text: string }) => void, private onClose: (id: string) => void) {
    this.server.on('error', (error) => console.error('[draft-editor]', error.message))
    this.server.listen(this.pipe)
  }

  private accept(socket: Socket) {
    this.sockets.add(socket)
    let buffer = ''
    let requestId = ''
    socket.setEncoding('utf8')
    socket.on('data', (data: string) => {
      buffer += data
      if (Buffer.byteLength(buffer) > maxBytes) { socket.destroy(); return }
      if (!buffer.includes('\n')) return
      try {
        const message: unknown = JSON.parse(buffer.slice(0, buffer.indexOf('\n')))
        buffer = buffer.slice(buffer.indexOf('\n') + 1)
        if (requestId) {
          if (message && typeof message === 'object' && 'saved' in message && message.saved === true) {
            this.saving.get(requestId)?.resolve()
            this.saving.delete(requestId)
          }
          return
        }
        if (!message || typeof message !== 'object' || !('text' in message) || typeof message.text !== 'string') throw new Error('Invalid draft')
        requestId = randomUUID()
        this.pending.set(requestId, socket)
        this.onOpen({ id: requestId, text: message.text })
      } catch { socket.destroy() }
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      this.sockets.delete(socket)
      if (requestId) {
        this.pending.delete(requestId)
        this.saving.get(requestId)?.reject(new Error('Codex 草稿尚未保存，编辑进程已关闭'))
        this.saving.delete(requestId)
        this.onClose(requestId)
      }
    })
  }

  complete(id: string, text: string | null) {
    if (text !== null && (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes / 2)) throw new Error('输入内容过长')
    const socket = this.pending.get(id)
    if (!socket) throw new Error('编辑请求已结束')
    this.pending.delete(id)
    return new Promise<void>((resolve, reject) => {
      this.saving.set(id, { resolve, reject })
      socket.write(JSON.stringify({ text }) + '\n')
    })
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const socket of this.sockets) socket.destroy()
    this.pending.clear()
    this.server.close()
  }
}

let launcher: string | undefined

export function draftEditorEnvironment(): Record<string, string> {
  if (!launcher) {
    const directory = mkdtempSync(join(app.getPath('temp'), 'spark-draft-launcher-'))
    launcher = join(directory, 'editor.cmd')
    // Scope Node mode to the helper, never the terminal or its Codex child.
    writeFileSync(launcher, '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%SPARK_DRAFT_EXECUTABLE%" "%SPARK_DRAFT_HELPER%" --spark-edit %*\r\nexit /b %errorlevel%\r\n', 'ascii')
    app.once('quit', () => { try { rmSync(launcher!); rmdirSync(directory) } catch { /* A closing child may still hold the wrapper. */ } })
  }
  return {
    SPARK_CODEX_EDITOR: `"${launcher}"`, SPARK_DRAFT_EXECUTABLE: process.execPath,
    SPARK_DRAFT_HELPER: join(app.getAppPath(), 'out', 'main', 'draft-editor.cjs')
  }
}
