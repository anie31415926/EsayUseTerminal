import { app, ipcMain, BrowserWindow, dialog } from 'electron'
import { mkdirSync } from 'node:fs'
import { registerPtyIpc, killAllSessions } from './ptyService'
import { WindowManager } from './WindowManager'
import { registerClipboardImageIpc } from './clipboardImages'
import { runDraftEditorHelper } from './draftEditor'
import { ApplicationShutdown } from './ApplicationShutdown'
import { reportLifecycle } from './lifecycleLog'
import { isolateWindowRuntime, launchWindowProcess } from './windowProcess'
import { registerPreferenceIpc } from './preferenceIpc'
import { saveWindowState } from './window'
import { reportStartup } from './startupReport'
import { registerInstanceIpc } from './instanceIpc'
import { registerReviewMonitorIpc } from './reviewMonitorIpc'
import { registerGeminiIpc } from './geminiService'

// 关键：让 Windows 任务栏/开始菜单识别这是独立应用，而不是 electron.exe 的默认图标
app.setAppUserModelId('com.sparkterminal.app')

// Shared application settings; each window gets a separate Chromium runtime below.
const editingDraft = process.argv.includes('--spark-edit')
if (process.env['SPARK_USER_DATA']) {
  app.setPath('userData', process.env['SPARK_USER_DATA'])
  mkdirSync(process.env['SPARK_USER_DATA'], { recursive: true })
}
const releaseRuntime = editingDraft ? () => {} : isolateWindowRuntime()
app.on('quit', releaseRuntime)

const shutdown = new ApplicationShutdown({
  cleanup: killAllSessions,
  quit: () => app.quit(),
  exit: (code) => app.exit(code),
  report: reportLifecycle
})
const windows = new WindowManager(undefined, () => {
  shutdown.request()
})
let openingWindow: Promise<void> | undefined

function registerWindowIpc() {
  ipcMain.on('app:renderer-ready', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || shutdown.started) return
    if (!win.isVisible()) win.show()
    if (!win.isVisible()) {
      reportStartup('The main window remained hidden')
      shutdown.request()
      return
    }
    reportLifecycle('window-ready')
    reportStartup()
  })
  ipcMain.on('app:renderer-failed', (_event, message: unknown) => {
    if (typeof message !== 'string') return
    reportLifecycle('renderer-startup-failed', message.slice(0, 2000))
    reportStartup(message.slice(0, 2000))
    shutdown.request()
  })
  ipcMain.handle('win:new', async (event) => {
    if (shutdown.started) throw new Error('应用正在退出，请稍后重新启动')
    if (openingWindow) return openingWindow
    const source = BrowserWindow.fromWebContents(event.sender)
    if (source) saveWindowState(source)
    openingWindow = launchWindowProcess().catch(async (error: unknown) => {
      reportLifecycle('window-launch-failed', String(error))
      const options: Electron.MessageBoxOptions = { type: 'error', title: 'Spark Terminal', message: '新窗口未能打开', detail: String(error), buttons: ['确定'] }
      if (source && !source.isDestroyed()) await dialog.showMessageBox(source, options)
      else await dialog.showMessageBox(options)
    }).finally(() => { openingWindow = undefined })
    return openingWindow
  })
  ipcMain.handle('win:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize())
  ipcMain.handle('win:toggle-maximize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.handle('win:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close())
  ipcMain.handle('win:set-bg', (e, color: string) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) return
    BrowserWindow.fromWebContents(e.sender)?.setBackgroundColor(color)
  })
  ipcMain.handle('dialog:pick-folder', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : r.filePaths[0]
  })
  // 启动参数：双击快捷方式想直接进某个内容包时用（bat 里 set SPARK_AUTO_PACK=<id>）
  ipcMain.handle('app:get-auto-pack', (event) => windows.takeAutoPackFor(event.sender.id))
}

// Every launch owns exactly one main window and its terminal process trees.
const autoPackId = process.env['SPARK_AUTO_PACK'] || ''
if (editingDraft) {
  // Compatibility for terminals started before the Node-only launcher was installed.
  void runDraftEditorHelper().then(() => app.exit(0), (error) => { console.error(error); app.exit(1) })
} else {
  let initialized = false
  app.whenReady().then(async () => {
    reportLifecycle('started', app.getPath('sessionData'))
    const preferences = await registerPreferenceIpc()
    if (shutdown.started) return
    registerPtyIpc(preferences)
    registerGeminiIpc(preferences)
    registerClipboardImageIpc()
    registerWindowIpc()
    const instances = await registerInstanceIpc(preferences)
    const reviewMonitor = registerReviewMonitorIpc(preferences, instances.boot.manager, instances.launchRepair, instances.peer)
    initialized = true
    const window = windows.create(autoPackId, instances.initialBounds)
    instances.attach(window)
    reviewMonitor?.attach(window)
  }).catch((error) => { reportLifecycle('startup-failed', String(error)); reportStartup(String(error)); shutdown.request() })

  app.on('before-quit', (event) => {
    if (shutdown.readyToQuit) return
    event.preventDefault()
    shutdown.request()
  })
  app.on('quit', () => shutdown.finished())

  app.on('window-all-closed', () => {
    if (initialized) shutdown.request()
  })
}
