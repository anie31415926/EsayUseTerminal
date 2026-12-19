import { createServer, type Server, type Socket } from 'node:net'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { validRegistration, type ReviewAutomation } from './ReviewAutomation'
import { validDispatchBinding, type DispatchBinding, type DispatchState } from '../src/shared/reviewMonitor'
import type { InstanceSnapshot } from '../src/shared/instances'

export class ReviewAutomationBridge {
  private server?: Server
  private sockets = new Set<Socket>()
  private token = randomUUID()
  private id = randomUUID()
  private manifest: string
  constructor(root: string, private automation: ReviewAutomation, private dispatch?: {
    status: () => DispatchState; arm: (b: DispatchBinding) => Promise<DispatchState>
    pause: (id?: string) => DispatchState; targets: () => Promise<InstanceSnapshot[]>
    retryBlocked: (jobId: string) => Promise<DispatchState>
    setListening: (running: boolean) => Promise<unknown>
  }) { this.manifest = join(root, 'review-monitor', 'bridge.json') }
  async start() {
    // One endpoint per user-data directory. Never steal another manager's endpoint.
    const suffix = createHash('sha256').update(this.manifest.toLowerCase()).digest('hex').slice(0, 32)
    const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\spark-review-${suffix}` : join(tmpdir(), `spark-review-${suffix.slice(-40)}.sock`)
    this.server = createServer((socket) => {
      this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket)); socket.on('error', () => {})
      socket.setTimeout(120000, () => socket.destroy()); socket.setEncoding('utf8')
      let buffer = ''; let bytes = 0; let handled = false
      socket.on('data', (chunk: string) => {
        if (handled) return
        bytes += Buffer.byteLength(chunk)
        if (bytes > 16000) { socket.destroy(); return }
        buffer += chunk
        if (!buffer.includes('\n')) return
        handled = true
        void (async () => {
          try {
            const r = JSON.parse(buffer.slice(0, buffer.indexOf('\n')))
            if (typeof r.token !== 'string' || Buffer.byteLength(r.token) !== Buffer.byteLength(this.token) || !timingSafeEqual(Buffer.from(r.token), Buffer.from(this.token))) throw new Error('认证失败')
            if (r.type === 'status') socket.end(JSON.stringify({ ok: true, result: { ...this.automation.status(), dispatch: this.dispatch?.status() } }) + '\n')
            else if (['listen-start', 'listen-stop'].includes(r.type) && this.dispatch) socket.end(JSON.stringify({ ok: true, result: await this.dispatch.setListening(r.type === 'listen-start') }) + '\n')
            else if (r.type === 'register' && validRegistration(r.registration)) socket.end(JSON.stringify({ ok: true, result: await this.automation.register(r.registration) }) + '\n')
            else if (r.type === 'dispatch-arm' && validDispatchBinding(r.binding) && this.dispatch) socket.end(JSON.stringify({ ok: true, result: await this.dispatch.arm(r.binding) }) + '\n')
            else if (r.type === 'dispatch-retry-blocked' && typeof r.jobId === 'string' && /^[a-f0-9-]{36}$/.test(r.jobId) && this.dispatch) socket.end(JSON.stringify({ ok: true, result: await this.dispatch.retryBlocked(r.jobId) }) + '\n')
            else if (r.type === 'dispatch-pause' && this.dispatch && (r.requestId === undefined || /^[1-9]\d{0,11}$/.test(r.requestId))) socket.end(JSON.stringify({ ok: true, result: this.dispatch.pause(r.requestId) }) + '\n')
            else if (r.type === 'targets' && this.dispatch) socket.end(JSON.stringify({ ok: true, result: (await this.dispatch.targets()).map((i) => ({ ...i, preview: '', sessions: i.sessions.map((s) => ({ ...s, preview: '' })) })) }) + '\n')
            else throw new Error('无效操作')
          } catch { socket.end(JSON.stringify({ ok: false, error: '自动接入被拒绝；请查询管理器状态，不要重复提审' }) + '\n') }
        })()
      })
    })
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject); this.server!.listen(endpoint, resolve) })
    mkdirSync(join(this.manifest, '..'), { recursive: true })
    writeFileSync(this.manifest, JSON.stringify({ version: 1, id: this.id, pid: process.pid, endpoint, token: this.token }), { mode: 0o600 })
  }
  stop() {
    for (const socket of this.sockets) socket.destroy()
    if (this.server?.listening) this.server.close()
    try { if (JSON.parse(readFileSync(this.manifest, 'utf8')).id === this.id) rmSync(this.manifest) } catch { /* Not our registration. */ }
  }
}
