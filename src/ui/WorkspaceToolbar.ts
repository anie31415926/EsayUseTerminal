import { createElement, PanelTopClose, PanelTopOpen } from 'lucide'
import { preserveViewport } from '../core/LayoutChanges'
import { registerShortcut } from '../shortcuts'
import { shortcutLabel } from '../shortcuts/bindings'

/** Owns disclosure only; workspace validation and pack execution remain independent. */
export class WorkspaceToolbar {
  private bar = document.getElementById('workspace-bar')!
  private toggle = document.getElementById('btn-workspace-toggle')! as HTMLButtonElement
  private unregister: () => void
  private events = new AbortController()

  constructor() {
    this.toggle.setAttribute('aria-controls', this.bar.id)
    this.toggle.addEventListener('click', () => this.setCollapsed(!this.bar.hidden), { signal: this.events.signal })
    this.unregister = registerShortcut('workspace.toggle', {
      allowInEditable: true, repeat: false, run: () => this.setCollapsed(!this.bar.hidden)
    })
    this.render()
  }

  setCollapsed(collapsed: boolean) {
    if (this.bar.hidden === collapsed) return
    preserveViewport(() => {
      const ownsFocus = this.bar.contains(document.activeElement)
      this.bar.hidden = collapsed
      this.render()
      if (ownsFocus) this.toggle.focus({ preventScroll: true })
    })
  }

  private render() {
    const expanded = !this.bar.hidden
    this.toggle.setAttribute('aria-expanded', String(expanded))
    this.toggle.title = `${expanded ? '收起' : '展开'}工作区与内容包 (${shortcutLabel('workspace.toggle')})`
    this.toggle.setAttribute('aria-label', this.toggle.title)
    const [tag, attrs, children] = expanded ? PanelTopClose : PanelTopOpen
    this.toggle.replaceChildren(createElement([tag, { ...attrs, width: 16, height: 16, 'aria-hidden': 'true' }, children]))
  }

  dispose() { this.events.abort(); this.unregister() }
}
