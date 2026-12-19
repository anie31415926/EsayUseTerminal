import { shortcutLabel } from '../shortcuts/bindings'
import { createElement, LocateFixed, PanelsTopLeft, X, FolderOpen, Check, Rocket, Settings, Plus, Maximize2, Minimize2, Minus } from 'lucide'
import { instanceColor, instanceLabel, type InstanceBoot, type InstanceConfig } from '../shared/instances'

/** 自定义标题栏：窗口控制与新建独立窗口 */
export class TitleBar {
  private off: (() => void)[] = []
  private timer?: ReturnType<typeof setTimeout>
  private locator?: HTMLElement

  constructor(private boot: InstanceBoot) {
    const tools: [string, typeof Plus][] = [
      ['#win-min', Minus], ['#win-max', Maximize2], ['#win-close', X], ['#btn-new-tab', Plus],
      ['#workspace-bar [data-act="browse"]', FolderOpen], ['#workspace-bar [data-act="go"]', Check],
      ['#pack-launch', Rocket], ['#btn-settings', Settings]
    ]
    const glyph = (symbol: typeof Plus) => createElement([symbol[0], { ...symbol[1], width: 15, height: 15, 'aria-hidden': 'true' }, symbol[2]])
    for (const [selector, symbol] of tools) {
      const control = document.querySelector<HTMLButtonElement>(selector)
      if (control) control.replaceChildren(glyph(symbol))
    }
    document.getElementById('win-max')!.append(glyph(Minimize2))
    this.updateIdentity(boot.config)
    this.off.push(
      window.spark.instances.onConfigChanged((config) => this.updateIdentity(config)),
      window.spark.instances.onIdentify((sessionId) => this.identify(sessionId))
    )
    const manager = document.getElementById('btn-instance-manager')
    if (manager) {
      manager.appendChild(createElement([PanelsTopLeft[0], { ...PanelsTopLeft[1], width: 16, height: 16 }, PanelsTopLeft[2]]))
      manager.onclick = async () => {
        manager.setAttribute('disabled', '')
        try { await window.spark.instances.openManager() }
        catch (error) { manager.title = `管理器启动失败：${String(error)}；点击重试` }
        finally { manager.removeAttribute('disabled') }
      }
    }
    const newWindow = document.getElementById('btn-new-window')!
    newWindow.title = `新建窗口 (${shortcutLabel('window.new')})`
    newWindow.onclick = () => { void window.spark.window.newWindow() }
    document.getElementById('win-min')!.onclick = () => window.spark.window.minimize()
    const zoom = () => document.documentElement.classList.contains('terminal-docked')
      ? window.spark.instances.zoom() : window.spark.window.toggleMaximize()
    document.getElementById('win-max')!.onclick = zoom
    document.querySelector<HTMLElement>('#titlebar .window-caption')!.ondblclick = event => {
      if (document.documentElement.classList.contains('terminal-docked') && !(event.target as HTMLElement).closest('button')) void zoom()
    }
    document.getElementById('win-close')!.onclick = () => window.spark.window.close()
  }

  private updateIdentity(config: InstanceConfig) {
    this.boot = { ...this.boot, config }
    const label = instanceLabel(this.boot.pid)
    const app = document.getElementById('app')!
    app.classList.add('instance-window')
    app.style.setProperty('--instance-color', instanceColor(this.boot.id, this.boot.identityColor))
    const caption = document.getElementById('window-instance')!
    caption.hidden = false
    caption.title = [config.name, label, config.group].filter(Boolean).join(' · ')
    caption.querySelector('.window-instance-name')!.textContent = config.name
    caption.querySelector('.window-instance-id')!.textContent = label
    document.title = `${config.name} · ${label} | Spark Terminal`
    const name = this.locator?.querySelector('.instance-locator-name')
    if (name) name.textContent = config.name
  }

  private identify(sessionId?: string) {
    if (!this.locator) {
      const locator = document.createElement('div')
      locator.className = 'instance-locator'
      locator.setAttribute('role', 'status')
      locator.setAttribute('aria-live', 'polite')
      locator.append(createElement([LocateFixed[0], { ...LocateFixed[1], width: 22, height: 22, 'aria-hidden': 'true' }, LocateFixed[2]]))
      const content = document.createElement('div')
      for (const [tag, className] of [['strong', 'instance-locator-heading'], ['span', 'instance-locator-name'], ['span', 'instance-locator-tab']]) {
        const node = document.createElement(tag); node.className = className; content.append(node)
      }
      const close = document.createElement('button')
      close.type = 'button'; close.title = '关闭定位提示'; close.setAttribute('aria-label', close.title)
      close.append(createElement([X[0], { ...X[1], width: 16, height: 16, 'aria-hidden': 'true' }, X[2]]))
      close.onclick = () => this.hideIdentity()
      locator.append(content, close)
      document.getElementById('app')!.append(locator)
      this.locator = locator
    }
    const tab = sessionId ? document.querySelector(`.tab[data-id="${CSS.escape(sessionId)}"] .tab-title`) : document.querySelector('.tab.active .tab-title')
    this.locator.querySelector('.instance-locator-heading')!.textContent = `已定位 · ${instanceLabel(this.boot.pid)}`
    this.locator.querySelector('.instance-locator-name')!.textContent = this.boot.config.name
    this.locator.querySelector('.instance-locator-tab')!.textContent = tab?.textContent || '终端窗口'
    this.locator.hidden = false
    document.getElementById('app')!.classList.add('is-identifying')
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.hideIdentity(), 4000)
  }

  private hideIdentity() {
    clearTimeout(this.timer)
    if (this.locator) this.locator.hidden = true
    document.getElementById('app')!.classList.remove('is-identifying')
  }

  dispose() {
    this.hideIdentity()
    this.locator?.remove()
    this.off.forEach((off) => off())
  }
}
