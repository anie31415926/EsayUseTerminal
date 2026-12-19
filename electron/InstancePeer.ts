import { createServer, createConnection, type Server, type Socket } from 'node:net'
import { mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import type { InstanceCommand, InstanceSnapshot } from '../src/shared/instances'
import { validInstanceCommand } from '../src/shared/instances'

interface Manifest { id: string; pid: number; token: string; manager: boolean }
const ID = /^[a-f0-9-]{36}$/
const MAX_BYTES = 1500000
const endpoint = (id: string) => process.platform === 'win32' ? String.raw`\\.\pipe\spark-terminal-${id}` : join(tmpdir(), `spark-terminal-${id}.sock`)
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export class PeerRequestError extends Error {
  constructor(message: string, readonly uncertain: boolean) { super(message) }
}

/** Each process owns its endpoint. No broker process or shared Chromium profile is required. */
export class InstancePeer {
  readonly id = randomUUID()
  private token = randomUUID()
  private server?: Server
  private sockets = new Set<Socket>()
  private directory: string

  constructor(
    root: string,
    readonly manager: boolean,
    private snapshot: () => InstanceSnapshot,
    private command: (command: InstanceCommand) => Promise<unknown>
  ) { this.directory = join(root, 'instance-registry') }

  async start() {
    await mkdir(this.directory, { recursive: true })
    this.server = createServer((socket) => {
      this.sockets.add(socket)
      socket.once('close', () => this.sockets.delete(socket))
      socket.on('error', () => {})
      socket.setTimeout(300000, () => socket.destroy())
      let bytes = 0
      let buffer = ''
      let handled = false
      socket.setEncoding('utf8')
      socket.on('data', (data: string) => {
        if (handled) return
        bytes += Buffer.byteLength(data)
        if (bytes > MAX_BYTES) { socket.destroy(); return }
        buffer += data
        if (!buffer.includes('\n')) return
        handled = true
        void (async () => {
          try {
            const request = JSON.parse(buffer.slice(0, buffer.indexOf('\n')))
            if (typeof request.token !== 'string' || request.token.length !== this.token.length || !timingSafeEqual(Buffer.from(request.token), Buffer.from(this.token))) throw new Error('实例认证失败')
            let result: unknown
            if (request.type === 'snapshot') result = this.snapshot()
            else if (request.type === 'command' && validInstanceCommand(request.command)) result = await this.command(request.command)
            else throw new Error('无效的实例操作')
            socket.end(JSON.stringify({ ok: true, result }) + '\n')
          } catch (error) { socket.end(JSON.stringify({ ok: false, error: message(error) }) + '\n') }
        })()
      })
    })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(endpoint(this.id), resolve)
    })
    try {
      await writeFile(join(this.directory, `${this.id}.json`), JSON.stringify({ id: this.id, pid: process.pid, token: this.token, manager: this.manager } satisfies Manifest), { flag: 'wx', mode: 0o600 })
    } catch (error) { await this.stop(); throw error }
  }

  private async manifests(): Promise<Manifest[]> {
    let names: string[]
    try { names = await readdir(this.directory) } catch { return [] }
    const manifests = await Promise.all(names.filter((name) => ID.test(name.slice(0, -5)) && name.endsWith('.json')).map(async (name) => {
      try {
        const entry: Manifest = JSON.parse(await readFile(join(this.directory, name), 'utf8'))
        if (entry.id + '.json' !== name || !ID.test(entry.token) || !Number.isInteger(entry.pid) || entry.pid < 1 || typeof entry.manager !== 'boolean') return null
        try { process.kill(entry.pid, 0) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') { await rm(join(this.directory, name), { force: true }); return null }
        }
        return entry
      } catch { return null }
    }))
    return manifests.filter((entry): entry is Manifest => entry !== null)
  }

  private request(entry: Manifest, body: { type: string; command?: InstanceCommand }, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const socket = createConnection(endpoint(entry.id))
      let buffer = ''
      let bytes = 0
      let finished = false
      let connected = false
      const uncertain = () => connected && (body.command?.type === 'send' || body.command?.type === 'pack')
      const finish = (error?: Error, result?: unknown) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        socket.destroy()
        if (error) reject(error)
        else resolve(result)
      }
      const timer = setTimeout(() => finish(new PeerRequestError('实例响应超时；结果未知，请检查终端后再决定是否重试', uncertain())), timeoutMs)
      socket.setEncoding('utf8')
      socket.on('connect', () => { connected = true; socket.write(JSON.stringify({ ...body, token: entry.token }) + '\n') })
      socket.on('error', () => finish(new PeerRequestError(uncertain() ? '实例连接中断，结果未知；请检查终端中的操作结果' : '实例已离线或无法连接', uncertain())))
      socket.on('end', () => { if (!finished) finish(new PeerRequestError('实例已关闭；结果未知，请检查终端中的操作结果', uncertain())) })
      socket.on('data', (data: string) => {
        bytes += Buffer.byteLength(data)
        if (bytes > MAX_BYTES) { finish(new Error('实例返回数据过大')); return }
        buffer += data
        if (!buffer.includes('\n')) return
        try {
          const response = JSON.parse(buffer.slice(0, buffer.indexOf('\n')))
          finish(response.ok ? undefined : new Error(response.error || '实例操作失败'), response.result)
        } catch { finish(new Error('实例返回无效数据')) }
      })
    })
  }

  async list(): Promise<InstanceSnapshot[]> {
    const entries = (await this.manifests()).filter((entry) => !entry.manager)
    const result = await Promise.all(entries.map(async (entry) => {
      try { return await this.request(entry, { type: 'snapshot' }, 1500) as InstanceSnapshot }
      catch { return null }
    }))
    return result.filter((entry): entry is InstanceSnapshot => !!entry).sort((a, b) => a.startedAt - b.startedAt)
  }

  async dispatch(id: string, command: InstanceCommand): Promise<unknown> {
    if (!ID.test(id) || !validInstanceCommand(command)) throw new Error('无效的实例操作')
    const entry = (await this.manifests()).find((entry) => entry.id === id)
    if (!entry) throw new Error('实例已离线')
    return this.request(entry, { type: 'command', command }, command.type === 'send' || command.type === 'pack' ? 260000 : 5000)
  }

  async workspaceAction(owner: number, action: 'manage' | 'zoom') {
    const entry = (await this.manifests()).find(m => m.manager && m.pid === owner)
    if (!entry) throw new Error('工作台已关闭')
    await this.request(entry, { type: 'command', command: { type: 'workspace-action', action, id: this.id } }, 1500)
  }

  async focusManager(): Promise<boolean> {
    for (const entry of (await this.manifests()).filter((entry) => entry.manager)) {
      try { await this.request(entry, { type: 'command', command: { type: 'focus' } }, 1500); return true } catch { /* Try the next live manager. */ }
    }
    return false
  }

  async stop() {
    await rm(join(this.directory, `${this.id}.json`), { force: true })
    for (const socket of this.sockets) socket.destroy()
    if (this.server?.listening) await new Promise<void>((resolve) => this.server!.close(() => resolve()))
    if (process.platform !== 'win32') await rm(endpoint(this.id), { force: true })
  }
}
