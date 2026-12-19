import type { TerminalSession } from '../terminal/TerminalSession'
import { bus } from '../core/EventBus'
import { registerInputShortcut, registerShortcut } from '../shortcuts'
import { shortcutLabel } from '../shortcuts/bindings'
import { prepareLayoutChange } from '../core/LayoutChanges'

/**
 * 查找框（Ctrl+F / 右键菜单"查找"）：
 * 输入即查、Enter 下一个、Shift+Enter 上一个、Esc 关闭并清除高亮。
 * 目标会话由 main 在 session:active 时注入。
 */
export class FindBox {
  private el: HTMLDivElement
  private input: HTMLInputElement
  private session: TerminalSession | null = null
  private visible = false
  private status = document.createElement('span')
  private hasMatch = false
  private disposers: (() => void)[] = []

  constructor() {
    this.el = document.createElement('div')
    this.el.className = 'findbar'
    this.el.style.display = 'none'
    this.el.innerHTML = `
      <input class="findbar-input" placeholder="查找…" spellcheck="false" />
      <button class="findbar-btn" data-act="prev" title="上一个 (${shortcutLabel('search.previous')})">↑</button>
      <button class="findbar-btn" data-act="next" title="下一个 (${shortcutLabel('search.next')})">↓</button>
      <button class="findbar-btn" data-act="close" title="关闭 (${shortcutLabel('search.close')})">✕</button>
    `
    document.getElementById('terminal-host')!.before(this.el)
    this.input = this.el.querySelector('.findbar-input')!
    this.input.setAttribute('aria-label', '查找终端输出')
    this.status.className = 'findbar-status'
    this.status.setAttribute('role', 'status')
    this.input.after(this.status)

    this.input.addEventListener('input', () => this.find(this.input.value, 'next'))
    this.disposers.push(registerInputShortcut('search.next', this.input, () => this.find(this.input.value, 'next')))
    this.disposers.push(registerInputShortcut('search.previous', this.input, () => this.find(this.input.value, 'prev')))
    this.disposers.push(registerShortcut('search.close', {
      allowInEditable: true, priority: 10,
      when: (event) => event.target instanceof Node && this.el.contains(event.target),
      run: () => this.close()
    }))

    this.el.addEventListener('click', (ev) => {
      const act = (ev.target as HTMLElement).closest('button')?.dataset.act
      if (act === 'next') this.find(this.input.value, 'next')
      else if (act === 'prev') this.find(this.input.value, 'prev')
      else if (act === 'close') this.close()
    })

    this.disposers.push(bus.on('search:toggle', ({ needle }) => {
      if (needle !== undefined) this.open(needle)
      else this.toggle()
    }))
  }

  dispose() { this.close(false); this.disposers.forEach((dispose) => dispose()); this.el.remove() }

  /** 供 main 在会话切换时更新目标 */
  setSession(session: TerminalSession | null) {
    if (session === this.session) return
    this.clearHighlights()
    this.session = session
    if (!session) this.close(false)
    else if (this.visible) this.find(this.input.value, 'next')
  }

  /** 当前绑定的 pty 会话 id（main 用它判断会话是否已经关闭） */
  get sessionId(): string {
    return this.session?.ptyId ?? ''
  }

  toggle() {
    if (this.visible) this.close()
    else this.open()
  }

  private open(needle?: string) {
    const sel = needle ?? this.session?.term.getSelection()
    if (!this.session) return
    prepareLayoutChange()
    this.visible = true
    this.el.style.display = 'flex'
    if (sel) this.input.value = sel
    this.input.focus({ preventScroll: true })
    this.input.select()
    if (this.input.value) this.find(this.input.value, 'next')
  }

  private close(restoreFocus = true) {
    prepareLayoutChange()
    this.visible = false
    this.el.style.display = 'none'
    this.clearHighlights()
    if (restoreFocus) this.session?.focus()
  }

  private find(term_: string, dir: 'next' | 'prev') {
    if (!this.session) return
    this.status.textContent = ''
    this.input.removeAttribute('aria-invalid')
    if (!term_) { this.clearHighlights(); this.session.term.clearSelection(); return }
    bus.emit('viewport:scroll-intent', { host: this.session.host })
    // decoration 参数为 ISearchOptions 必填项，给高亮色让命中项可见
    const opts = {
      decorations: {
        matchOverviewRuler: '#a3e635',
        activeMatchColorOverviewRuler: '#8b5cf6',
        matchBorder: '#a3e635',
        activeMatchBorder: '#8b5cf6'
      }
    }
    try {
      const found = dir === 'next' ? this.session.search.findNext(term_, opts) : this.session.search.findPrevious(term_, opts)
      this.hasMatch = found
      if (!found) {
        this.status.textContent = '无匹配'
        this.input.setAttribute('aria-invalid', 'true')
      }
    } catch { /* addon 未就绪时忽略 */ }
  }

  private clearHighlights() {
    try {
      this.session?.search.clearDecorations()
      if (this.hasMatch) this.session?.term.clearSelection()
    } catch { /* The previous session may already be disposed. */ }
    this.hasMatch = false
  }
}
