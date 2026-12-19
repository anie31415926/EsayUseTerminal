import { createElement, ListOrdered, ArrowDownToLine, X } from 'lucide'
import type { TerminalSession } from '../terminal/TerminalSession'
import { readSentMessages, type SentMessage } from '../terminal/SentMessages'
import { bus } from '../core/EventBus'
import { registerInputShortcut, registerShortcut } from '../shortcuts'
import { shortcutLabel } from '../shortcuts/bindings'

/** A non-modal transcript index; opening it never resizes the live terminal. */
export class MessageNavigator {
  private session: TerminalSession | null = null
  private panel = document.createElement('section')
  private filter = document.createElement('input')
  private list = document.createElement('ol')
  private status = document.createElement('span')
  private toggleButton = document.createElement('button')
  private latestButton = document.createElement('button')
  private controls = document.createElement('div')
  private messages: SentMessage[] = []
  private rendered = ''
  private timer: ReturnType<typeof setTimeout> | undefined
  private parsed: { dispose(): void } | undefined
  private disposers: (() => void)[] = []

  constructor(host: HTMLElement) {
    this.controls.className = 'message-controls'
    this.toggleButton.id = 'btn-messages'
    this.setIcon(this.toggleButton, ListOrdered, `已发送消息 (${shortcutLabel('messages.toggle')})`)
    this.toggleButton.setAttribute('aria-controls', 'message-navigator')
    this.toggleButton.setAttribute('aria-expanded', 'false')
    this.setIcon(this.latestButton, ArrowDownToLine, '回到最新输出')
    this.latestButton.id = 'btn-latest-output'
    this.controls.append(this.toggleButton, this.latestButton)
    document.getElementById('status-shell')!.after(this.controls)
    this.toggleButton.onclick = () => this.toggle()
    this.latestButton.onclick = () => {
      this.close(false)
      this.session?.followLatestOutput()
      this.session?.focus()
    }

    this.panel.id = 'message-navigator'
    this.panel.className = 'message-navigator'
    this.panel.hidden = true
    this.panel.setAttribute('aria-label', '已发送消息')
    const header = document.createElement('header')
    const title = document.createElement('strong')
    title.textContent = '已发送消息'
    const close = document.createElement('button')
    this.setIcon(close, X, '关闭消息列表')
    close.onclick = () => this.close()
    this.status.className = 'message-count'
    this.status.setAttribute('role', 'status')
    header.append(title, this.status, close)
    this.filter.type = 'search'
    this.filter.placeholder = '搜索消息 / #序号'
    this.filter.setAttribute('aria-label', '搜索已发送消息或输入 #序号')
    this.filter.autocomplete = 'off'
    this.filter.spellcheck = false
    this.filter.oninput = () => this.render()
    this.list.className = 'message-list'
    this.list.setAttribute('aria-label', '消息位置')
    this.panel.append(header, this.filter, this.list)
    host.append(this.panel)

    const within = (event: KeyboardEvent) => !this.panel.hidden && event.target instanceof Node && this.panel.contains(event.target)
    this.disposers.push(
      registerShortcut('messages.toggle', { allowInEditable: true, run: () => this.toggle() }),
      registerInputShortcut('messages.select', this.filter, () => this.list.querySelector<HTMLButtonElement>('button')?.click()),
      registerShortcut('menu.close', { priority: 15, allowInEditable: true, when: within, run: () => this.close() }, 'messages'),
      registerShortcut('menu.next', { priority: 15, allowInEditable: true, when: within, run: () => this.move(1) }, 'messages'),
      registerShortcut('menu.previous', { priority: 15, allowInEditable: true, when: within, run: () => this.move(-1) }, 'messages')
    )
    document.addEventListener('mousedown', this.onOutside, true)
    this.setSession(null)
  }

  private setIcon(button: HTMLButtonElement, icon: typeof X, label: string) {
    button.type = 'button'
    button.title = label
    button.setAttribute('aria-label', label)
    const [tag, attrs, children] = icon
    button.append(createElement([tag, { ...attrs, width: 16, height: 16, 'aria-hidden': 'true' }, children]))
  }

  get sessionId() { return this.session?.ptyId ?? '' }

  setSession(session: TerminalSession | null) {
    if (this.session !== session) this.close(false)
    this.parsed?.dispose()
    this.session = session
    this.toggleButton.disabled = this.latestButton.disabled = !session
    this.parsed = session?.term.onWriteParsed(() => {
      if (this.panel.hidden || this.timer) return
      this.timer = setTimeout(() => { this.timer = undefined; this.refresh() }, 250)
    })
  }

  toggle() {
    if (!this.panel.hidden) { this.close(); return }
    if (!this.session) return
    this.panel.hidden = false
    this.toggleButton.setAttribute('aria-expanded', 'true')
    this.refresh()
    this.filter.focus({ preventScroll: true })
    this.filter.select()
  }

  private refresh() {
    if (!this.session || this.panel.hidden) return
    this.messages = readSentMessages(this.session.term)
    this.render()
  }

  private render() {
    const query = this.filter.value.trim().toLocaleLowerCase()
    const number = /^#?\d+$/.test(query) ? Number(query.replace('#', '')) : null
    const matches = this.messages.filter(message => !query || (number !== null ? message.number === number : message.text.toLocaleLowerCase().includes(query)))
    this.status.textContent = query ? `${matches.length} / ${this.messages.length}` : `${this.messages.length} 条`
    const key = JSON.stringify(matches.map(message => [message.number, message.text]))
    if (key === this.rendered) return
    this.rendered = key
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLButtonElement>('[data-message]')?.dataset.message
    const top = this.list.scrollTop
    this.list.replaceChildren()
    for (const message of matches) {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.message = String(message.number)
      const label = document.createElement('span')
      label.className = 'message-number'
      label.textContent = `#${message.number}`
      const preview = document.createElement('span')
      preview.className = 'message-preview'
      preview.textContent = message.text
      button.title = message.text
      button.append(label, preview)
      button.onclick = () => this.jump(message)
      item.append(button)
      this.list.append(item)
    }
    if (!matches.length) {
      const empty = document.createElement('li')
      empty.className = 'message-empty'
      empty.textContent = query ? '没有匹配的消息' : '当前终端历史中暂无已发送消息'
      this.list.append(empty)
    }
    if (focused) this.list.querySelector<HTMLButtonElement>(`[data-message="${focused}"]`)?.focus({ preventScroll: true })
    this.list.scrollTop = top
  }

  private jump(message: SentMessage) {
    if (!this.session || this.session.term.buffer.active.type !== 'normal') return
    // Resolve again: output may have replayed or trimmed history while the list was open.
    const current = readSentMessages(this.session.term).find(item => item.number === message.number && item.text === message.text)
    if (!current) { this.refresh(); this.status.textContent = '消息位置已更新，请重新选择'; return }
    bus.emit('viewport:scroll-intent', { host: this.session.host })
    this.session.term.scrollToLine(Math.max(0, current.line - 2))
    this.session.term.select(0, current.line, this.session.term.cols)
    this.close(false)
    this.session.focus()
  }

  private move(direction: number) {
    const buttons = [...this.list.querySelectorAll<HTMLButtonElement>('button')]
    if (!buttons.length) return
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = index < 0 ? (direction > 0 ? 0 : buttons.length - 1) : Math.min(buttons.length - 1, Math.max(0, index + direction))
    buttons[next].focus({ preventScroll: true })
    buttons[next].scrollIntoView({ block: 'nearest' })
  }

  private onOutside = (event: MouseEvent) => {
    if (!this.panel.hidden && event.target instanceof Node && !this.panel.contains(event.target) && !this.controls.contains(event.target)) this.close(false)
  }

  private close(restoreFocus = true) {
    const wasOpen = !this.panel.hidden
    this.panel.hidden = true
    this.toggleButton.setAttribute('aria-expanded', 'false')
    clearTimeout(this.timer)
    this.timer = undefined
    if (wasOpen && restoreFocus) this.toggleButton.focus({ preventScroll: true })
  }

  dispose() {
    this.close(false)
    this.parsed?.dispose()
    this.disposers.forEach(dispose => dispose())
    document.removeEventListener('mousedown', this.onOutside, true)
    this.panel.remove()
    this.controls.remove()
  }
}
