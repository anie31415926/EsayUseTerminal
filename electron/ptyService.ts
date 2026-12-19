import { ipcMain, BrowserWindow } from 'electron'
import * as pty from 'node-pty'
import { homedir, release } from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as path from 'node:path'
import * as fs from 'node:fs'
import { shellArguments } from './shellIntegration'
import { DraftEditorBridge, draftEditorEnvironment } from './draftEditor'
import { ProcessTreeCleanup } from './ProcessTreeCleanup'
import type { PtyCompatibility } from '../src/shared/pty'
import type { Preferences } from './Preferences'
import { GEMINI_MODEL_KEY, normalizeGeminiModel } from '../src/shared/gemini'

const compatibility: PtyCompatibility = process.platform === 'win32'
  ? { windowsPty: { backend: 'conpty', buildNumber: Number(release().split('.')[2]) || 0 } }
  : {}

const execFileAsync = promisify(execFile)

/**
 * 起一个 pty。Windows 上优先用 node-pty 自带的 conpty.dll（VS Code 同款）。
 * 原因：系统 ConPTY 的 kill() 会 fork 一个 conpty_console_list_agent 去枚举控制台进程，
 * 而原生 kill 几乎同时就把控制台销毁了，两者抢时序 —— agent 里的 AttachConsole 必然失败，
 * 于是每关一个标签/退出应用，就往控制台吐一坨未捕获异常栈（功能无影响，纯噪音）。
 * conpty.dll 的 kill 走另一条分支，不 fork agent，因此彻底没有这个问题。
 * dll 加载不出来时（比如被安全软件拦）自动回退系统 ConPTY，功能不受影响。
 */
function spawnPty(shellPath: string, cwd: string, cols: number, rows: number, editorEnv: Record<string, string>): pty.IPty {
  // windowsHide 在 typings 里没收录，但运行时透传给 ConPTY/winpty，保留兜底
  const opts: pty.IWindowsPtyForkOptions & { windowsHide?: boolean } = {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: { ...process.env, TERM: 'xterm-256color', ...editorEnv } as Record<string, string>,
    // windowsHide: 兜底老版本 ConPTY 不可用时避免弹出黑框
    windowsHide: true,
    useConpty: true
  }

  if (process.platform === 'win32') {
    try {
      return pty.spawn(shellPath, shellArguments(shellPath), { ...opts, useConptyDll: true })
    } catch (err) {
      console.warn('[pty] conpty.dll 不可用，回退系统 ConPTY：', (err as Error)?.message ?? err)
    }
  }
  return pty.spawn(shellPath, shellArguments(shellPath), opts)
}

/** 窗口或 webContents 任一销毁后都别再 send，否则主进程会抛 Object has been destroyed */
function canSend(win: BrowserWindow): boolean {
  return !win.isDestroyed() && !win.webContents.isDestroyed()
}

/**
 * PtySession —— 主进程侧的单个终端会话封装。
 * 与渲染进程的 TerminalSession 一一对应，通过 IPC 解耦。
 */
class PtySession {
  readonly id: string
  readonly ownerId: number
  private proc: pty.IPty
  private win: BrowserWindow
  readonly shellPath: string
  readonly cwd: string
  /**
   * 进程是否已经结束。
   * 对已退出的 pty 再 kill 是纯粹的坑（Windows 上会 fork 枚举控制台进程的 agent 并抛
   * AttachConsole failed）。虽然现在默认走 conpty.dll 不再 fork，但闸门留着：
   * 幂等 + 保住回退系统 ConPTY 时的那条路径。
   */
  private exited = false
  private buf = ''
  private flushTimer: NodeJS.Timeout | null = null
  private disposables: { dispose: () => void }[] = []
  private editor: DraftEditorBridge | null = null

  constructor(win: BrowserWindow, shellPath: string, cwd: string, cols: number, rows: number, preferences?: Preferences) {
    this.id = randomUUID()
    this.ownerId = win.webContents.id
    this.win = win
    this.shellPath = shellPath
    this.cwd = cwd
    if (process.platform === 'win32') {
      this.editor = new DraftEditorBridge(
        (request) => { if (canSend(win)) win.webContents.send(`pty:edit:${this.id}`, request) },
        (id) => { if (canSend(win)) win.webContents.send(`pty:edit-closed:${this.id}`, id) }
      )
    }
    try {
      const geminiModel = preferences ? normalizeGeminiModel(preferences.getItem(GEMINI_MODEL_KEY)) : ''
      const prefEnv = preferences ? { SPARK_PREFERENCES_DIR: preferences.directory, ...(geminiModel && geminiModel !== 'auto' ? { SPARK_GEMINI_MODEL: geminiModel } : {}) } : {}
      this.proc = spawnPty(shellPath, cwd, cols, rows, { SPARK_SESSION_ID: this.id, ...prefEnv, ...(this.editor ? { ...draftEditorEnvironment(), SPARK_DRAFT_PIPE: this.editor.pipe } : {}) })
    } catch (error) { this.editor?.dispose(); throw error }

    // pty 输出 -> 合帧后推给渲染进程（高频 cat/日志输出时按 ~16ms 合批，减少 IPC 洪水）
    this.disposables.push(this.proc.onData((data) => {
      this.buf += data
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 16)
    }))

    this.disposables.push(this.proc.onExit(({ exitCode, signal }) => {
      this.exited = true
      this.editor?.dispose()
      this.flush()
      if (canSend(win)) {
        win.webContents.send(`pty:exit:${this.id}`, { exitCode, signal })
      }
      sessions.delete(this.id)
    }))
  }

  private flush() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null }
    if (this.buf && canSend(this.win)) this.win.webContents.send(`pty:data:${this.id}`, this.buf)
    this.buf = ''
  }

  write(data: string) { this.proc.write(data) }
  completeEdit(id: string, text: string | null) { return this.editor?.complete(id, text) }
  resize(cols: number, rows: number) {
    try { this.proc.resize(cols, rows) } catch { /* 已退出的 pty 忽略 */ }
  }
  isExited() { return this.exited }

  kill() {
    if (this.exited) return
    this.exited = true            // 先置位再 kill，防止 onExit 与调用方重入
    try { this.editor?.dispose() } catch (error) { console.error('[pty:cleanup] editor disposal failed', error) }
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null }
    for (const d of this.disposables) { try { d.dispose() } catch { /* noop */ } }
    this.disposables = []
    processCleanup.terminate(this.proc)
  }
}

const sessions = new Map<string, PtySession>()
const processCleanup = new ProcessTreeCleanup()
let shuttingDown = false

/**
 * shell 白名单：渲染进程只允许从探测到的候选里挑，不给任意 exe 开口子。
 */
async function whereExe(name: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('where', [name], { timeout: 5000 })
    const first = stdout.trim().split(/\r?\n/)[0]
    return first && first.toLowerCase().endsWith('.exe') ? first : null
  } catch {
    return null
  }
}

async function detectShellCandidates(): Promise<string[]> {
  const out: string[] = []
  if (process.platform === 'win32') {
    for (const name of ['pwsh.exe', 'powershell.exe', 'cmd.exe']) {
      const p = await whereExe(name)
      if (p) out.push(p)
    }
    return out.length ? out : [path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe')]
  }
  const shells = [process.env['SHELL'], '/bin/bash', '/bin/sh', '/bin/zsh'].filter((s): s is string => !!s)
  for (const s of shells) {
    try { if (fs.existsSync(s)) out.push(s) } catch { /* ignore */ }
  }
  return out.length ? out : ['/bin/sh']
}

async function resolveShell(requested?: string): Promise<{ path: string; candidates: string[] }> {
  const candidates = await getCachedCandidates()
  if (
    requested &&
    candidates.some((c) => path.normalize(c).toLowerCase() === path.normalize(requested).toLowerCase())
  ) {
    return { path: requested, candidates }
  }
  return { path: candidates[0], candidates }
}

let cachedCandidates: string[] | null = null
async function getCachedCandidates(): Promise<string[]> {
  if (!cachedCandidates) cachedCandidates = await detectShellCandidates()
  return cachedCandidates
}

function defaultCwd(): string {
  return homedir()
}

/** 校验目录（不只是「存在」：路径可能是个文件，或者是空串） */
export function resolveCwd(value = ''): string {
  let requested = value.trim()
  if ((requested.startsWith('"') && requested.endsWith('"')) ||
      (requested.startsWith("'") && requested.endsWith("'"))) requested = requested.slice(1, -1)
  // Migrate the old display label, which used to be persisted as an actual path.
  if (!requested || requested === '默认（用户主目录）') return defaultCwd()
  if (!path.isAbsolute(requested)) throw new Error('工作区必须是绝对路径')
  const cwd = path.normalize(requested)
  try {
    if (fs.statSync(cwd).isDirectory()) return cwd
  } catch { /* Report invalid paths instead of silently starting in a different directory. */ }
  throw new Error(`工作区目录不存在或不可访问：${cwd}`)
}

export function killAllSessions() {
  shuttingDown = true
  for (const s of [...sessions.values()]) {
    if (!s.isExited()) s.kill()
  }
  sessions.clear()
  return processCleanup.drain()
}

export function killWindowSessions(ownerId: number) {
  for (const [id, session] of sessions) {
    if (session.ownerId !== ownerId) continue
    session.kill()
    sessions.delete(id)
  }
}

function ownedSession(ownerId: number, id: string): PtySession | undefined {
  const session = sessions.get(id)
  return session?.ownerId === ownerId ? session : undefined
}

export function registerPtyIpc(preferences?: Preferences) {
  // 新建会话：返回 sessionId（shell 必须命中白名单）
  ipcMain.handle('pty:spawn', async (e, opts: { cols?: number; rows?: number; cwd?: string; shell?: string }) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) throw new Error('窗口已销毁，无法创建终端会话')
    const { path: shellPath, candidates } = await resolveShell(opts?.shell)
    if (shuttingDown) throw new Error('应用正在退出，已取消创建终端')
    if (!canSend(win)) throw new Error('窗口已关闭，已取消创建终端')
    const requestedCwd = opts?.cwd ?? ''
    const cwd = resolveCwd(requestedCwd)
    console.log(`[pty:spawn] shell=${shellPath} requestedCwd='${requestedCwd}' -> cwd='${cwd}'`)

    const s = new PtySession(win, shellPath, cwd, opts?.cols ?? 80, opts?.rows ?? 24, preferences)
    sessions.set(s.id, s)
    return { id: s.id, shellPath, cwd, candidates, ...compatibility }
  })

  ipcMain.on('pty:write', (e, id: string, data: string) => ownedSession(e.sender.id, id)?.write(data))
  ipcMain.handle('pty:edit-complete', (e, sessionId: string, requestId: string, text: string | null) => {
    const session = ownedSession(e.sender.id, sessionId)
    if (!session) throw new Error('终端已关闭')
    return session.completeEdit(requestId, text)
  })
  ipcMain.on('pty:resize', (e, id: string, cols: number, rows: number) => ownedSession(e.sender.id, id)?.resize(cols, rows))
  ipcMain.on('pty:kill', (e, id: string) => {
    const session = ownedSession(e.sender.id, id)
    if (session) { session.kill(); sessions.delete(id) }
  })

  // 渲染进程热重载后重建会话列表用
  ipcMain.handle('pty:list', (e) =>
    [...sessions.values()].filter((s) => s.ownerId === e.sender.id).map((s) => ({ id: s.id, shellPath: s.shellPath, cwd: s.cwd, ...compatibility }))
  )
  ipcMain.handle('shell:detect', () => getCachedCandidates())
  ipcMain.handle('workspace:resolve', (_e, cwd: string) => resolveCwd(cwd))
}
