import { app, ipcMain, screen, type BrowserWindow, type Rectangle } from 'electron'
import { nextInstanceBounds, instanceSlots } from './instanceLayout'
import { bindWorkspace, joinWorkspace } from './instanceWorkspace'
import { workspaceWindows } from './window'
import { isWorkspaceSkin, type WorkspaceSkin } from '../src/shared/instances'
import { join } from 'node:path'
import { launchRepairInstance } from './repairLauncher'
import { randomUUID } from 'node:crypto'
import { InstancePeer, PeerRequestError } from './InstancePeer'
import { launchWindowProcess } from './windowProcess'
import { resolveCwd } from './ptyService'
import type { Preferences } from './Preferences'
import { LIBRARY_KEY, libraryPacks } from '../src/presets/library'
import { instanceColor, instanceLabel, nextInstanceColor, validInstanceCommand, validInstanceConfig, validInstanceReport, type InstanceBoot, type InstanceCommand, type InstanceConfig, type InstanceLaunchResult, type InstanceReport, type InstanceResult, type InstanceSnapshot } from '../src/shared/instances'

export async function registerInstanceIpc(preferences: Preferences) {
  let config: InstanceConfig = { name: `终端 ${process.pid}`, group: '', cwd: '' }
  try {
    const initial: unknown = JSON.parse(process.env.SPARK_INSTANCE_CONFIG || 'null')
    if (validInstanceConfig(initial)) config = initial
  } catch { /* Ordinary launches need no configuration. */ }
  const manager = process.env.SPARK_MANAGER_ONLY === '1' || process.argv.includes('--manager')
  const startedAt = Date.now()
  let identityColor = nextInstanceColor([])
  let report: InstanceReport = { activeSessionId: '', sessions: [], preview: '', cwd: config.cwd, busy: false, progress: '' }
  let win: BrowserWindow | undefined
  let workspace: ReturnType<typeof bindWorkspace> | undefined
  let membership: ReturnType<typeof joinWorkspace> | undefined
  const windowTitle = () => manager ? 'Spark 实例管理器' : `${config.name} · ${instanceLabel(process.pid)} | Spark Terminal`
  let launching = false
  let openingManager: Promise<void> | undefined
  const pending = new Map<string, { resolve: (result: InstanceResult) => void; timer: ReturnType<typeof setTimeout> }>()
  const forward = (command: InstanceCommand): Promise<InstanceResult> => {
    if (!win || win.isDestroyed()) return Promise.reject(new Error('实例窗口已关闭'))
    return new Promise((resolve) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ ok: false, message: '操作超时，结果未知；请检查终端后再决定是否重试', uncertain: true })
      }, 250000)
      pending.set(id, { resolve, timer })
      win!.webContents.send('instances:command', id, command)
    })
  }
  const snapshot = (): InstanceSnapshot => {
    const live = win && !win.isDestroyed() ? win : undefined
    const dock = live && workspaceWindows.has(live) ? membership?.child.state() : undefined
    return {
      ...config, ...report, id: peer.id, pid: process.pid, startedAt, identityColor,
      dock, minimized: dock?.minimized ?? live?.isMinimized(),
      windowBounds: live?.getNormalBounds()
    }
  }
  const execute = async (command: InstanceCommand): Promise<InstanceResult> => {
    if (command.type === 'rename') {
      config = { ...config, name: command.name.trim(), group: command.group.trim() }
      if (win && !win.isDestroyed()) {
        win.setTitle(windowTitle())
        win.webContents.send('instances:config-changed', config)
      }
      return { ok: true, message: '实例信息已更新' }
    }
    if (!win || win.isDestroyed()) throw new Error('实例窗口已关闭')
    if (command.type === 'workspace-action' && manager) {
      win.webContents.send('instances:workspace-action', command.action, command.id)
      return { ok: true, message: '已切换工作台' }
    }
    if (!workspaceWindows.has(win)) membership = undefined
    if (membership && (command.type === 'tile' || ((command.type === 'workspace' || command.type === 'dock') && membership.owner !== command.owner))) {
      return { ok: false, message: '终端已在其他工作台中' }
    }
    if (command.type === 'dock' && !manager) {
      membership ??= joinWorkspace(win, command.owner, command.host)
      win.webContents.send('instances:docked', true, command.skin, command.motion, command.zoomed)
      membership.child.layout(command.bounds ?? null)
      return { ok: true, message: '终端已嵌入' }
    }
    if (command.type === 'workspace' && !manager) {
      if (command.action === 'close') {
        if (!membership) return { ok: false, message: '终端不在工作台中' }
        membership.release()
        membership = undefined
        setTimeout(() => win?.close(), 100)
      } else if (command.action === 'release') {
        membership?.release()
        membership = undefined
      }
      return { ok: true, message: '工作台已同步' }
    }
    if (command.type === 'tile' && !manager) {
      const displays = screen.getAllDisplays()
      const primary = screen.getPrimaryDisplay().id
      const slots = instanceSlots(displays, primary)
      const bounds = slots[command.index]
      if (!bounds) return { ok: false, message: '屏幕已排满' }
      if (win.isMinimized()) win.restore()
      if (win.isMaximized()) win.unmaximize()
      win.setMinimumSize(Math.min(640, bounds.width), Math.min(420, bounds.height))
      win.setBounds(bounds)
      win.showInactive()
      win.moveTop()
      return { ok: true, message: '已排列' }
    }
    if (command.type === 'close') {
      setTimeout(() => win?.close(), 100)
      return { ok: true, message: '已请求关闭实例' }
    }
    if (command.type === 'focus') {
      if (membership && !membership.child.state().visible) return { ok: false, message: '终端当前已被工作台隐藏' }
      // Resolve the exact tab before highlighting or raising any window.
      const result = command.sessionId && !manager ? await forward(command) : { ok: true, message: '已切换到实例' }
      if (!result.ok) return result
      if (win.isDestroyed()) throw new Error('实例窗口已关闭')
      if (membership && !membership.child.state().visible) return { ok: false, message: '终端当前已被工作台隐藏' }
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      if (command.identify && !manager) {
        win.webContents.send('instances:identify', command.sessionId)
        return { ok: true, message: `已定位 ${config.name} · ${instanceLabel(process.pid)}` }
      }
      return result
    }
    return forward(command)
  }
  const peer = new InstancePeer(app.getPath('userData'), manager, snapshot, execute)
  process.env.SPARK_INSTANCE_ID = peer.id
  let initialBounds: Rectangle | undefined
  if (!manager) {
    const running = await peer.list()
    identityColor = nextInstanceColor(running.map((instance) => instanceColor(instance.id, instance.identityColor)))
    if (process.env.SPARK_TILE_INSTANCE === '1') {
      delete process.env.SPARK_TILE_INSTANCE
      initialBounds = nextInstanceBounds(screen.getAllDisplays(), screen.getPrimaryDisplay().id, running)
    }
  }
  await peer.start()
  const own = (senderId: number) => !!win && !win.isDestroyed() && win.webContents.id === senderId
  ipcMain.on('instances:focus-docked', event => {
    if (win && own(event.sender.id) && workspaceWindows.has(win)) membership?.child.focus()
  })
  ipcMain.handle('instances:boot', (): InstanceBoot => ({ manager, config, id: peer.id, pid: process.pid, identityColor }))
  ipcMain.on('instances:report', (event, value: unknown) => {
    if (own(event.sender.id) && !manager && validInstanceReport(value)) report = value
  })
  ipcMain.on('instances:reply', (event, id: string, result: InstanceResult) => {
    if (!own(event.sender.id) || !result || typeof result.ok !== 'boolean' || typeof result.message !== 'string' || result.message.length > 2000) return
    const request = pending.get(id)
    if (!request) return
    clearTimeout(request.timer)
    pending.delete(id)
    request.resolve(result)
  })
  ipcMain.handle('instances:list', () => peer.list())
  ipcMain.handle('instances:workspace', (event, ids: string[] | null, page: number, force: boolean, modal: boolean, skin: WorkspaceSkin, motion: boolean, focus: string) => {
    if (!manager || !own(event.sender.id) || !workspace || !Number.isSafeInteger(page) || page < 0 || typeof force !== 'boolean' || typeof modal !== 'boolean'
      || (ids !== null && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id !== peer.id)))) throw new Error('无效的工作台操作')
    if (!isWorkspaceSkin(skin) || typeof motion !== 'boolean' || typeof focus !== 'string') throw new Error('无效的工作台设置')
    return workspace(ids, page, force, modal, skin, motion, focus)
  })
  ipcMain.handle('instances:zoom', event => {
    if (own(event.sender.id) && membership) return peer.workspaceAction(membership.owner, 'zoom')
  })
  ipcMain.handle('instances:dispatch', async (event, id: string, command: unknown) => {
    if (!manager || !own(event.sender.id) || !validInstanceCommand(command) || command.type === 'dock' || command.type === 'workspace') throw new Error('无效的管理器操作')
    try { return await peer.dispatch(id, command) }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error), uncertain: error instanceof PeerRequestError && error.uncertain } satisfies InstanceResult }
  })
  ipcMain.handle('instances:open-manager', () => {
    if (membership && win && workspaceWindows.has(win)) return peer.workspaceAction(membership.owner, 'manage')
    openingManager ??= (async () => {
      if (!await peer.focusManager()) await launchWindowProcess({ managerOnly: true })
    })().finally(() => { openingManager = undefined })
    return openingManager
  })
  ipcMain.handle('instances:launch', async (event, rows: unknown): Promise<InstanceLaunchResult[]> => {
    if (!manager || !own(event.sender.id) || !Array.isArray(rows) || rows.length < 1 || rows.length > 12 || !rows.every(validInstanceConfig)) throw new Error('每批可启动 1 至 12 个有效实例')
    if (launching) throw new Error('上一批实例仍在启动')
    launching = true
    const results: InstanceLaunchResult[] = []
    try {
      // Bound simultaneous Chromium startup and preserve per-instance error details.
      for (const instance of rows as InstanceConfig[]) {
        try {
          if (instance.packId && !libraryPacks(preferences.getItem(LIBRARY_KEY)).some((pack) => pack.id === instance.packId)) throw new Error('初始化内容包已不存在，请重新选择')
          const cwd = instance.cwd ? resolveCwd(instance.cwd) : ''
          await launchWindowProcess({ instance: { ...instance, cwd }, tile: true })
          results.push({ id: '', name: instance.name, ok: true, message: '已启动' })
        } catch (error) { results.push({ id: '', name: instance.name, ok: false, message: error instanceof Error ? error.message : String(error) }) }
      }
    } finally { launching = false }
    return results
  })
  app.once('will-quit', () => { void peer.stop().catch(() => {}) })
  return {
    peer,
    initialBounds,
    boot: { manager, config, id: peer.id, pid: process.pid, identityColor } satisfies InstanceBoot,
    async launchRepair(taskFile: string, cwd: string, requestId: string) {
      return launchRepairInstance(taskFile, cwd, requestId, peer, (instance) => launchWindowProcess({ instance }), process.execPath, join(__dirname, 'review-repair-worker.cjs'))
    },
    attach(window: BrowserWindow) {
      win = window
      window.webContents.on('did-finish-load', () => {
        if (membership && workspaceWindows.has(window)) window.webContents.send('instances:docked', true)
        if (manager && workspaceWindows.has(window)) void workspace?.(null, 0, false, false)
      })
      if (manager) workspace = bindWorkspace(window, peer)
      window.setTitle(windowTitle())
      window.on('page-title-updated', (event) => {
        event.preventDefault()
        window.setTitle(windowTitle())
      })
      window.once('closed', () => {
        for (const request of pending.values()) { clearTimeout(request.timer); request.resolve({ ok: false, message: '实例窗口已关闭，结果未知', uncertain: true }) }
        pending.clear()
      })
    }
  }
}
