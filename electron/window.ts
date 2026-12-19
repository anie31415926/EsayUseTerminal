import { BrowserWindow, shell, app, screen } from 'electron'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { reportLifecycle } from './lifecycleLog'
import { reportStartup } from './startupReport'

/** 窗口位置/大小持久化：存 userData/window-state.json */
export interface WindowState {
  tiled?: boolean
  bounds?: { x?: number; y?: number; width: number; height: number }
  isMaximized?: boolean
}

function stateFile(): string {
  return join(app.getPath('userData'), 'window-state.json')
}

export function loadWindowState(): WindowState {
  try {
    if (existsSync(stateFile())) {
      const s = JSON.parse(readFileSync(stateFile(), 'utf-8')) as WindowState
      // 防呆：保存的视频模式可能落在已拔掉的显示器外
      if (s.bounds && s.bounds.width >= 500 && s.bounds.height >= 350) {
        // 坐标在任何显示器的可视范围都兜不住时，只丢位置保留大小
        // （loadWindowState 在 app ready 后调用，screen 可用）
        const b = s.bounds
        const onSomeDisplay = screen.getAllDisplays().some((d) => {
          const da = d.workArea
          const overlapOne = b.x != null && b.x < da.x + da.width && b.x + b.width > da.x
          const overlapTwo = b.y != null && b.y < da.y + da.height && b.y + b.height > da.y
          return overlapOne && overlapTwo
        })
        if (!onSomeDisplay) return { ...s, bounds: { width: b.width, height: b.height } }
      }
      return s
    }
  } catch { /* 损坏文件当无状态 */ }
  return {}
}

export const workspaceWindows = new WeakSet<BrowserWindow>()

export function saveWindowState(win: BrowserWindow) {
  if (workspaceWindows.has(win)) return
  const temporary = `${stateFile()}.${randomUUID()}.tmp`
  try {
    const b = win.getNormalBounds()
    writeFileSync(temporary, JSON.stringify({
      bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
      isMaximized: win.isMaximized()
    } satisfies WindowState))
    renameSync(temporary, stateFile())
  } catch { /* 存不进去就算了 */ }
  finally { try { rmSync(temporary, { force: true }) } catch { /* Optional state. */ } }
}

export function createMainWindow(state: WindowState = {}): BrowserWindow {
  const b = state.bounds
  const win = new BrowserWindow({
    width: b?.width ?? 1180,
    height: b?.height ?? 760,
    x: b?.x,
    y: b?.y,
    minWidth: state.tiled && b ? Math.min(640, b.width) : 640,
    minHeight: state.tiled && b ? Math.min(420, b.height) : 420,
    show: false,
    frame: false,            // 自定义标题栏，年轻感
    titleBarStyle: 'hidden',
    backgroundColor: '#0e1116',
    autoHideMenuBar: true,
    icon: join(__dirname, '../../build/icon.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      // Terminal output and layout must keep up when another window covers this one.
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (state.isMaximized) win.maximize()
  let shown = false
  const startupTimer = setTimeout(() => {
    if (!shown && !win.isDestroyed()) {
      reportLifecycle('window-startup-timeout')
      reportStartup('The main window did not become visible before the startup deadline')
      win.destroy()
    }
  }, 15000)
  const show = () => {
    if (shown || win.isDestroyed()) return
    win.show()
    // Windows may consume an inherited SW_HIDE on the first ShowWindow call.
    if (!win.isVisible()) win.show()
    if (!win.isVisible()) return
    shown = true
    clearTimeout(startupTimer)
    reportLifecycle('window-shown')
  }
  win.once('ready-to-show', show)
  win.webContents.once('did-finish-load', show)
  win.once('closed', () => clearTimeout(startupTimer))

  // 调试：把渲染进程 console / preload 错误转发到主进程 stdout
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[renderer:${level}] ${message}  (${sourceId}:${line})`)
  })
  win.webContents.on('preload-error', (_e, preloadPath, error) => {
    console.error(`[preload-error] ${preloadPath}:`, error)
  })
  win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    console.error(`[did-fail-load] ${code} ${desc}`)
    if (isMainFrame && code !== -3 && !shown && !win.isDestroyed()) {
      reportLifecycle('window-load-failed', `code=${code}`)
      reportStartup(`Unable to load the main window (${code}: ${desc})`)
      win.destroy()
    }
  })

  // 开发态加载 vite dev server，生产态加载打包产物
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']).catch(() => {})
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html')).catch(() => {})
  }

  // 安全：仅放行 http/https 的站内导航，其余交给系统浏览器
  const isWebUrl = (url: string) => { try { return ['http:', 'https:'].includes(new URL(url).protocol) } catch { return false } }
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) {
      e.preventDefault()
      if (isWebUrl(url)) shell.openExternal(url)
    }
  })

  return win
}
