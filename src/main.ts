import './styles/base.css'
import { TerminalController } from './terminal/TerminalController'
import { TitleBar } from './ui/TitleBar'
import { TabBar } from './ui/TabBar'
import { StatusBar } from './ui/StatusBar'
import { SettingsPanel } from './ui/SettingsPanel'
import { ShortcutPanel } from './ui/ShortcutPanel'
import { GeminiAssistantPanel } from './ui/GeminiAssistantPanel'
import { shortcutLabel } from './shortcuts/bindings'
import { FindBox } from './ui/FindBox'
import { WorkspaceBar } from './ui/WorkspaceBar'
import { WorkspaceToolbar } from './ui/WorkspaceToolbar'
import { WorkspaceManager } from './core/WorkspaceManager'
import { PackBar } from './ui/PackBar'
import { launchPack, type PackLaunchOptions } from './presets/launch'
import { LIBRARY_KEY, libraryPacks } from './presets/library'
import { preferences } from './core/preferences'
import { attachContextMenu } from './ui/ContextMenu'
import { ScrollBar } from './ui/ScrollBar'
import { MessageNavigator } from './ui/MessageNavigator'
import { themeManager } from './core/ThemeManager'
import { bus } from './core/EventBus'
import { shortcuts } from './shortcuts'
import { registerAppShortcuts } from './shortcuts/registerAppShortcuts'
import { registerShortcut } from './shortcuts'
import { InstanceAgent } from './manager/InstanceAgent'

function shellName(full: string): string {
  return full.split(/[\\/]/).pop() ?? full
}

async function main() {
  try {
    themeManager.apply(themeManager.current)
    const boot = await window.spark.instances.boot()
    if (boot.manager) {
      const { mountInstanceManager } = await import('./manager/InstanceManager')
      mountInstanceManager()
      window.spark.startup?.ready()
      return
    }

    const host = document.getElementById('terminal-host')!
    const controller = new TerminalController(host)
    let shellPath = ''
    const workspace = new WorkspaceManager((cwd) => controller.create(shellPath, cwd), boot.config.cwd || undefined)
    const agent = new InstanceAgent(controller, () => workspace.current)
    window.addEventListener('unload', () => agent.dispose(), { once: true })
    const detachShortcuts = shortcuts.attach(window)
    const unregisterShortcuts = registerAppShortcuts(controller, () => {
      void controller.create(shellPath, workspace.current || undefined)
    })
    window.addEventListener('unload', () => { unregisterShortcuts(); detachShortcuts() }, { once: true })

    const titleBar = new TitleBar(boot)
    window.addEventListener('unload', () => titleBar.dispose(), { once: true })
    const findBox = new FindBox()
    window.addEventListener('unload', () => findBox.dispose(), { once: true })
    const statusBar = new StatusBar()
    const shortcutPanel = new ShortcutPanel()
    const shortcutButton = document.getElementById('btn-shortcuts')!
    shortcutButton.title = `快捷键 (${shortcutLabel('shortcuts.toggle')})`
    shortcutButton.onclick = () => shortcutPanel.toggle()
    window.addEventListener('unload', () => shortcutPanel.dispose(), { once: true })

    const workspaceToolbar = new WorkspaceToolbar()
    window.addEventListener('unload', () => workspaceToolbar.dispose(), { once: true })
    const workspaceBar = new WorkspaceBar((cwd) => workspace.apply(cwd), workspace.current, () => workspaceToolbar.setCollapsed(false))
    window.addEventListener('unload', () => workspaceBar.dispose(), { once: true })
    try { await workspace.initialize() }
    catch (error) { workspaceBar.showError(error) }

    const settings = new SettingsPanel({
      getFontSize: () => controller.active()?.getFontSize() ?? 13,
      setFontSize: (n) => controller.active()?.setFontSize(n),
      onOpenShortcuts: () => shortcutPanel.toggle()
    })
    const geminiPanel = new GeminiAssistantPanel({
      insertToTerminal: (command, execute = false) => {
        const active = controller.active()
        if (!active || active.isExited()) return
        active.term.paste(command)
        if (execute) window.spark.write(active.ptyId, '\r')
        active.focus()
      },
      onModelChanged: (model) => statusBar.setGeminiModel(model)
    })
    window.addEventListener('unload', () => geminiPanel.dispose(), { once: true })
    statusBar.setGeminiModel(geminiPanel.getModel())
    bus.on('gemini:model-changed', ({ model }) => statusBar.setGeminiModel(model))
    const offGeminiToggle = registerShortcut('gemini.toggle', {
      allowInEditable: true,
      repeat: false,
      run: () => geminiPanel.toggle(document.getElementById('btn-gemini') ?? undefined)
    })
    window.addEventListener('unload', () => offGeminiToggle(), { once: true })
    statusBar.bind(() => settings.toggle(document.getElementById('btn-settings')!), () => geminiPanel.toggle(document.getElementById('btn-gemini') ?? undefined))

    new TabBar({
      onClickTab: (id) => controller.activate(id),
      onCloseTab: (id) => controller.close(id),
      onNewTab: () => void controller.create(shellOf(controller), workspace.current || undefined)
    })

    // 会话切换：滚动条重绑 + 状态栏缩放显示同步
    const scrollBar = new ScrollBar(host)
    const messages = new MessageNavigator(host)
    window.addEventListener('unload', () => messages.dispose(), { once: true })
    bus.on('session:active', ({ id }) => {
      const s = controller.all().find((x) => x.ptyId === id)
      if (s) {
        messages.setSession(s)
        findBox.setSession(s)
        scrollBar.bind(s)
        statusBar.setZoom(s.getZoom())
        statusBar.setDim(s.term.cols, s.term.rows)
        statusBar.setShell(shellName(s.shellPath || 'shell'))
      } else {
        messages.setSession(null)
        findBox.setSession(null)
        scrollBar.unbind()
        statusBar.setShell('\u2014')
        statusBar.setDim(0, 0)
        statusBar.setZoom(1)
      }
    })

    // TabBar 拖拽重排 -> 会话顺序同步（Ctrl+Tab 邻居依赖）
    bus.on('tabs:reorder', ({ ids }) => controller.reorder(ids))

    // 终端右键菜单
    attachContextMenu(host, () => controller.active(), () => void controller.create(shellPath, workspace.current || undefined))

    // shell 候选：新 API 返回数组（带白名单），旧 preload 兼容单值
    if (typeof window.spark.detectShells === 'function') {
      const candidates = await window.spark.detectShells()
      shellPath = candidates[0] ?? ''
    } else {
      const legacy = await (window.spark as unknown as { detectShell?: () => Promise<string> }).detectShell?.()
      shellPath = legacy?.trim().split(/\r?\n/)[0] ?? ''
    }

    // Content packs use the selected terminal; only an empty window needs a new session.
    const packBar = new PackBar(async (pack, options, startup) => {
      const origin = controller.active()
      const run = (options: PackLaunchOptions) => launchPack(controller, shellPath, pack, workspace.current, options)
      const result = await (startup ? agent.initialize(pack, run, options) : run(options))
      if (result === 'success' && pack.injectText && pack.autoSubmit !== false && workspaceBar.canCollapse && (!origin || controller.active() === origin)) workspaceToolbar.setCollapsed(true)
      return result
    })

    // 热重载恢复：优先接管主管里还活着的 pty 会话
    const restored = await controller.restore()

    // 启动时是否被 bat/快捷方式指定了「自动进某个内容包」
    const autoPackId = (await window.spark.getAutoPack?.()) || ''
    let library: string | null = null
    try { library = preferences.getItem(LIBRARY_KEY) } catch { /* Built-in startup packs remain available. */ }
    const autoPack = libraryPacks(library).find((p) => p.id === autoPackId)

    if (autoPack && !restored) {
      // 双击快捷方式直达：不开默认空标签，直接建包对应的会话
      console.log(`[boot] 自动启动内容包：${autoPack.id}`)
      void packBar.launch(autoPack, true)
    } else if (!restored) {
      await controller.create(shellPath, workspace.current || undefined)
      if (autoPackId && !autoPack) workspaceBar.showError('初始化内容包已不存在，未注入或发送内容')
    }

    // 首个会话在 bus 监听注册前就绪时，显式补绑 find 目标
    const first = controller.active()
    if (first) {
      messages.setSession(first)
      findBox.setSession(first)
      scrollBar.bind(first)
      statusBar.setZoom(first.getZoom())
      statusBar.setDim(first.term.cols, first.term.rows)
      statusBar.setShell(shellName(first.shellPath || 'shell'))
    }

    host.addEventListener('wheel', (e) => {
      if (!e.ctrlKey || e.deltaY === 0) return
      e.preventDefault()
      e.stopPropagation()
      const s = controller.active()
      if (!s) return
      const delta = e.deltaY < 0 ? 0.1 : -0.1
      s.setZoom(s.getZoom() + delta)
    }, { passive: false, capture: true })

    // 拖文件进终端 → 粘贴带引号的路径（含空格也安全），并聚焦终端
    host.addEventListener('dragover', (e) => { e.preventDefault() })
    host.addEventListener('drop', (e) => {
      e.preventDefault()
      const files = [...(e.dataTransfer?.files ?? [])]
      // File.path 在 Electron 新版本已被移除，改用 preload 的 webUtils 桥；旧版本回退取值
      const paths = files
        .map((f) => window.spark.getPathForFile?.(f) || (f as File & { path?: string }).path || '')
        .filter((p): p is string => !!p)
      if (!paths.length) return
      const line = paths.map((p) => (p.includes(' ') ? `"${p}"` : p)).join(' ')
      const s = controller.active()
      if (s) { window.spark.write(s.ptyId, line); s.focus() }
    })

    // 会话关闭：查找框 / 滚动条别再抓着已经 dispose 的 term
    bus.on('session:closed', ({ id }) => {
      if (findBox.sessionId === id) findBox.setSession(null)
      if (scrollBar.sessionId === id) scrollBar.unbind()
      if (messages.sessionId === id) messages.setSession(null)
    })
    window.spark.startup?.ready()
  } catch (err) {
    console.error('[boot][FATAL]', err)
    window.spark.startup?.failed(String(err))
  }
}

function shellOf(controller: TerminalController): string {
  return controller.active()?.shellPath || ''
}

main()
