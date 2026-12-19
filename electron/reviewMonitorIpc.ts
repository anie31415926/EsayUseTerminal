import { app, BrowserWindow, ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { ReviewMonitor } from './ReviewMonitor'
import { validMonitorConfig, validDispatchBinding, type ReviewMonitorConfig } from '../src/shared/reviewMonitor'
import type { Preferences } from './Preferences'
import { ReviewRepair } from './ReviewRepair'
import type { RepairAuthorization } from '../src/shared/reviewMonitor'
import { ReviewAutomation } from './ReviewAutomation'
import { ReviewAutomationBridge } from './reviewAutomationBridge'
import { ReviewDispatch } from './ReviewDispatch'
import type { InstancePeer } from './InstancePeer'
import type { DispatchBinding } from '../src/shared/reviewMonitor'

const execute = promisify(execFile)
export async function readP4LabCredential(): Promise<string> {
  if (process.platform !== 'win32') return process.env.P4LAB_TOKEN || ''
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('P4LAB_TOKEN', 'User')"], { windowsHide: true, timeout: 5000, maxBuffer: 8192, encoding: 'utf8' })
  return stdout.trim() || process.env.P4LAB_TOKEN || ''
}

export function registerReviewMonitorIpc(preferences: Preferences, manager: boolean, launchRepair: (taskFile: string, cwd: string, requestId: string) => Promise<string>, peer: InstancePeer) {
  if (!manager) return
  let config: ReviewMonitorConfig = { requestIds: [], intervalSeconds: 60 }
  try { const saved = JSON.parse(preferences.getItem('spark.reviewMonitor') || 'null'); if (validMonitorConfig(saved)) config = saved } catch { /* Default remains disabled and empty. */ }
  const repairs = new ReviewRepair(app.getPath('userData'), readP4LabCredential, launchRepair)
  const dispatch = new ReviewDispatch(app.getPath('userData'), peer, readP4LabCredential)
  const monitor = new ReviewMonitor(app.getPath('userData'), config, readP4LabCredential, undefined, async (snapshot) => {
    await automation.observe(snapshot)
    await repairs.observe(snapshot)
    await dispatch.observe(snapshot)
  })
  const automation = new ReviewAutomation(app.getPath('userData'), monitor, repairs, readP4LabCredential,
    () => preferences.setItem('spark.reviewMonitor', JSON.stringify(monitor.status().config)), undefined,
    () => !dispatch.status().bindings.some((b) => b.enabled))
  const armDispatch = async (b: DispatchBinding) => {
    if (!validDispatchBinding(b)) throw new Error('无效的原终端派单绑定')
    if (repairs.status().enabled || automation.status().entries.some((e) => e.registration.mode === 'repair' && ['waiting', 'active', 'registering'].includes(e.state))) throw new Error('请先停用独立 AI 自动回修，避免双重派发')
    monitor.includeRequest(b.requestId)
    preferences.setItem('spark.reviewMonitor', JSON.stringify(monitor.status().config))
    await monitor.start()
    return dispatch.arm(b, monitor.status().config.requestIds)
  }
  const setListening = async (running: boolean) => {
    if (!running) { automation.pause(); repairs.pause(); dispatch.pause() }
    return running ? monitor.start() : monitor.stop()
  }
  const bridge = new ReviewAutomationBridge(app.getPath('userData'), automation, {
    status: () => dispatch.status(), arm: armDispatch, pause: (id?: string) => dispatch.pause(id),
    retryBlocked: (jobId: string) => {
      if (!monitor.status().running || repairs.status().enabled
        || automation.status().entries.some((e) => e.registration.mode === 'repair' && ['waiting', 'active', 'registering'].includes(e.state))) throw new Error('请先开启监听并停用独立 AI 回修')
      return dispatch.retryBlocked(jobId, monitor.status().config.requestIds)
    },
    targets: () => peer.list(), setListening
  })
  let owner: BrowserWindow | undefined
  const allowed = (sender: Electron.WebContents) => !!owner && !owner.isDestroyed() && owner.webContents === sender
  ipcMain.handle('review-monitor:status', (event) => {
    if (!allowed(event.sender)) throw new Error('无效的监听管理窗口')
    return { ...monitor.status(), automation: automation.status().entries, dispatch: dispatch.status() }
  })
  ipcMain.handle('review-monitor:configure', (event, value: unknown) => {
    if (!allowed(event.sender) || !validMonitorConfig(value)) throw new Error('无效的监听配置')
    const state = monitor.configure(value)
    preferences.setItem('spark.reviewMonitor', JSON.stringify(value))
    return state
  })
  ipcMain.handle('review-monitor:set-running', async (event, running: unknown) => {
    if (!allowed(event.sender) || typeof running !== 'boolean') throw new Error('无效的监听开关')
    return setListening(running)
  })
  ipcMain.handle('review-monitor:check', async (event) => {
    if (!allowed(event.sender)) throw new Error('无效的监听管理窗口')
    await monitor.check(); return monitor.status()
  })
  ipcMain.handle('review-repair:status', (event) => {
    if (!allowed(event.sender)) throw new Error('无效的回修管理窗口')
    return repairs.status()
  })
  ipcMain.handle('review-repair:arm', async (event, authorization: RepairAuthorization) => {
    if (!allowed(event.sender) || !monitor.status().running) throw new Error('请先启用指定请求的监听')
    if (dispatch.status().bindings.some((b) => b.enabled)) throw new Error('请先停用原终端自动派单，避免双重派发')
    const state = await repairs.arm(authorization, monitor.status().config.requestIds)
    automation.pause(true)
    return state
  })
  ipcMain.handle('review-repair:pause', (event) => {
    if (!allowed(event.sender)) throw new Error('无效的回修管理窗口')
    automation.pause(true); return repairs.pause()
  })
  ipcMain.handle('review-dispatch:pause', (event) => {
    if (!allowed(event.sender)) throw new Error('无效的派单管理窗口')
    return dispatch.pause()
  })
  ipcMain.handle('review-dispatch:arm', (event, b: DispatchBinding) => {
    if (!allowed(event.sender)) throw new Error('无效的派单管理窗口')
    return armDispatch(b)
  })
  const stop = () => { automation.pause(); repairs.pause(); dispatch.pause(); monitor.stop(); bridge.stop() }
  app.once('will-quit', stop)
  return {
    attach(window: BrowserWindow) {
      owner = window
      void bridge.start().catch(() => { /* Another manager owns external registration. Never take over. */ })
      window.once('closed', stop)
    }
  }
}
