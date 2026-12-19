import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { PtyCompatibility } from '../src/shared/pty'
import type { CachedAttachment, ImageAttachment } from '../src/shared/images'
import type { ReviewMonitorConfig, ReviewMonitorState, RepairAuthorization, RepairState, DispatchBinding, DispatchState } from '../src/shared/reviewMonitor'
import type { InstanceBoot, InstanceCommand, InstanceConfig, InstanceLaunchResult, InstanceReport, InstanceResult, InstanceSnapshot } from '../src/shared/instances'
import type { GeminiChatRequest, GeminiChatResponse, GeminiModelOption, GeminiStatus } from '../src/shared/gemini'

/**
 * preload 桥：渲染进程只能通过这里暴露的 API 与主进程通信，
 * 保持 contextIsolation = true 的安全模型（sandbox: true，无 Node 能力）。
 */
import type { WorkspaceAction, WorkspaceSkin } from '../src/shared/instances'
window.addEventListener('pointerdown', event => {
  if (event.isTrusted && document.documentElement.classList.contains('terminal-docked')) {
    ipcRenderer.send('instances:focus-docked')
  }
}, true)

ipcRenderer.on('instances:docked', (_event, active: boolean, skin: WorkspaceSkin, motion: boolean, zoomed: boolean) => {
  document.documentElement.classList.toggle('terminal-docked', active)
  document.documentElement.classList.toggle('dock-aurora', active && skin === 'aurora')
  document.documentElement.classList.toggle('dock-cyberpunk', active && skin === 'cyberpunk')
  document.documentElement.classList.toggle('dock-overclock', active && skin === 'overclock')
  document.documentElement.classList.toggle('dock-tide', active && skin === 'tide')
  document.documentElement.classList.toggle('dock-motion', active && motion)
  document.documentElement.classList.toggle('dock-zoomed', active && zoomed)
  const maximize = document.getElementById('win-max')
  if (maximize) maximize.title = active ? zoomed ? '恢复平铺' : '聚焦此终端' : '最大化'
})
const api = {
  reviewMonitor: {
    armDispatch: (binding: DispatchBinding) => ipcRenderer.invoke('review-dispatch:arm', binding) as Promise<DispatchState>,
    pauseDispatch: () => ipcRenderer.invoke('review-dispatch:pause') as Promise<DispatchState>,
    repairStatus: () => ipcRenderer.invoke('review-repair:status') as Promise<RepairState>,
    armRepair: (authorization: RepairAuthorization) => ipcRenderer.invoke('review-repair:arm', authorization) as Promise<RepairState>,
    pauseRepair: () => ipcRenderer.invoke('review-repair:pause') as Promise<RepairState>,
    status: () => ipcRenderer.invoke('review-monitor:status') as Promise<ReviewMonitorState>,
    configure: (config: ReviewMonitorConfig) => ipcRenderer.invoke('review-monitor:configure', config) as Promise<ReviewMonitorState>,
    setRunning: (running: boolean) => ipcRenderer.invoke('review-monitor:set-running', running) as Promise<ReviewMonitorState>,
    check: () => ipcRenderer.invoke('review-monitor:check') as Promise<ReviewMonitorState>
  },
  instances: {
    boot: () => ipcRenderer.invoke('instances:boot') as Promise<InstanceBoot>,
    onConfigChanged: (callback: (config: InstanceConfig) => void) => {
      const listener = (_event: unknown, config: InstanceConfig) => callback(config)
      ipcRenderer.on('instances:config-changed', listener)
      return () => ipcRenderer.off('instances:config-changed', listener)
    },
    onIdentify: (callback: (sessionId?: string) => void) => {
      const listener = (_event: unknown, sessionId?: string) => callback(sessionId)
      ipcRenderer.on('instances:identify', listener)
      return () => ipcRenderer.off('instances:identify', listener)
    },
    list: () => ipcRenderer.invoke('instances:list') as Promise<InstanceSnapshot[]>,
    openManager: () => ipcRenderer.invoke('instances:open-manager') as Promise<void>,
    workspace: (ids: string[] | null, page = 0, force = false, modal = false, skin: WorkspaceSkin = 'aurora', motion = true, focus = '') =>
      ipcRenderer.invoke('instances:workspace', ids, page, force, modal, skin, motion, focus) as Promise<number>,
    zoom: () => ipcRenderer.invoke('instances:zoom') as Promise<void>,
    onWorkspaceAction: (fn: (action: WorkspaceAction, id: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, action: WorkspaceAction, id: string) => fn(action, id)
      ipcRenderer.on('instances:workspace-action', listener)
      return () => ipcRenderer.off('instances:workspace-action', listener)
    },
    launch: (rows: InstanceConfig[]) => ipcRenderer.invoke('instances:launch', rows) as Promise<InstanceLaunchResult[]>,
    dispatch: (id: string, command: InstanceCommand) => ipcRenderer.invoke('instances:dispatch', id, command) as Promise<InstanceResult>,
    report: (report: InstanceReport) => ipcRenderer.send('instances:report', report),
    onCommand: (callback: (command: InstanceCommand) => Promise<InstanceResult>) => {
      const listener = (_event: unknown, id: string, command: InstanceCommand) => {
        void Promise.resolve().then(() => callback(command)).catch((error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : String(error) }))
          .then((result) => ipcRenderer.send('instances:reply', id, result))
      }
      ipcRenderer.on('instances:command', listener)
      return () => ipcRenderer.off('instances:command', listener)
    }
  },
  gemini: {
    status: (forceRefresh = false) => ipcRenderer.invoke('gemini:status', forceRefresh) as Promise<GeminiStatus>,
    listModels: (forceRefresh = false) => ipcRenderer.invoke('gemini:list-models', forceRefresh) as Promise<{ models: GeminiModelOption[]; cliAvailable: boolean }>,
    setModel: (model: string) => ipcRenderer.invoke('gemini:set-model', model) as Promise<string>,
    setArgs: (args: string) => ipcRenderer.invoke('gemini:set-args', args) as Promise<string>,
    chat: (request: GeminiChatRequest) => ipcRenderer.invoke('gemini:chat', request) as Promise<GeminiChatResponse>
  },
  startup: {
    ready: () => ipcRenderer.send('app:renderer-ready'),
    failed: (message: string) => ipcRenderer.send('app:renderer-failed', message)
  },
  preferences: {
    onChange: (callback: (key: string) => void) => {
      const listener = (_event: unknown, key: string) => callback(key)
      ipcRenderer.on('preferences:changed', listener)
      return () => ipcRenderer.off('preferences:changed', listener)
    },
    getItem: (key: string): string | null => {
      const reply = ipcRenderer.sendSync('preferences:get', key)
      if (reply.error) throw new Error(reply.error)
      return reply.value
    },
    setItem: (key: string, value: string) => {
      const reply = ipcRenderer.sendSync('preferences:set', key, value)
      if (reply.error) throw new Error(reply.error)
    },
    removeItem: (key: string) => {
      const reply = ipcRenderer.sendSync('preferences:set', key, null)
      if (reply.error) throw new Error(reply.error)
    }
  },
  spawn: (opts: { cols?: number; rows?: number; cwd?: string; shell?: string }) =>
    ipcRenderer.invoke('pty:spawn', opts) as Promise<{ id: string; shellPath: string; cwd?: string; candidates: string[] } & PtyCompatibility>,
  write: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
  completeEdit: (sessionId: string, requestId: string, text: string | null) => ipcRenderer.invoke('pty:edit-complete', sessionId, requestId, text) as Promise<void>,
  onEdit: (id: string, callback: (request: { id: string; text: string }) => void) => {
    const channel = `pty:edit:${id}`
    const listener = (_: unknown, request: { id: string; text: string }) => callback(request)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.off(channel, listener)
  },
  onEditClosed: (id: string, callback: (requestId: string) => void) => {
    const channel = `pty:edit-closed:${id}`
    const listener = (_: unknown, requestId: string) => callback(requestId)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.off(channel, listener)
  },
  resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
  kill: (id: string) => ipcRenderer.send('pty:kill', id),
  detectShells: () => ipcRenderer.invoke('shell:detect') as Promise<string[]>,

  // 活着的 pty 会话清单（渲染进程热重载后重建绑定用）
  listSessions: () => ipcRenderer.invoke('pty:list') as Promise<({ id: string; shellPath: string; cwd?: string } & PtyCompatibility)[]>,

  // 弹出系统目录选择框，返回选中路径（取消返回 null）
  pickFolder: () => ipcRenderer.invoke('dialog:pick-folder') as Promise<string | null>,
  resolveCwd: (cwd: string) => ipcRenderer.invoke('workspace:resolve', cwd) as Promise<string>,

  // 启动时是否要自动触发某个内容包 id（由 bat 脚本通过 SPARK_AUTO_PACK 注入）
  getAutoPack: () => ipcRenderer.invoke('app:get-auto-pack') as Promise<string>,

  images: {
    paste: () => ipcRenderer.invoke('images:paste') as Promise<ImageAttachment | null>,
    add: (bytes: Uint8Array) => ipcRenderer.invoke('images:add', bytes) as Promise<ImageAttachment>,
    addVideo: (bytes: Uint8Array, extension: string) => ipcRenderer.invoke('images:add-video', bytes, extension) as Promise<CachedAttachment>,
    preview: (id: string) => ipcRenderer.invoke('images:preview', id) as Promise<string>,
    retain: (ids: string[]) => ipcRenderer.invoke('images:retain', ids) as Promise<void>,
    release: (ids: string[]) => ipcRenderer.invoke('images:release', ids) as Promise<void>
  },

  /**
   * 取拖入文件的真实路径。
   * Electron 新版本已移除非标准的 File.path，必须走 webUtils（只能在渲染进程侧调用）。
   * 失败返回空串，调用方自行降级。
   */
  getPathForFile: (file: File): string => {
    try { return webUtils.getPathForFile(file) } catch { return '' }
  },

  // 事件订阅：返回 unsubscribe 函数
  onData: (id: string, cb: (data: string) => void) => {
    const ch = `pty:data:${id}`
    const listener = (_: unknown, data: string) => cb(data)
    ipcRenderer.on(ch, listener)
    return () => ipcRenderer.off(ch, listener)
  },
  onExit: (id: string, cb: (info: { exitCode: number; signal?: number }) => void) => {
    const ch = `pty:exit:${id}`
    const listener = (_: unknown, info: { exitCode: number; signal?: number }) => cb(info)
    ipcRenderer.on(ch, listener)
    return () => ipcRenderer.off(ch, listener)
  },

  // 窗口控制（自定义标题栏）
  window: {
    newWindow: () => ipcRenderer.invoke('win:new') as Promise<void>,
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('win:toggle-maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    setBg: (color: string) => ipcRenderer.invoke('win:set-bg', color)
  }
}

contextBridge.exposeInMainWorld('spark', api)

export type SparkApi = typeof api
