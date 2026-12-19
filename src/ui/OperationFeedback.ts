import { preserveViewport } from '../core/LayoutChanges'

/** A compact, non-modal operation status. It never writes into terminal output. */
export class OperationFeedback {
  readonly element = document.createElement('div')
  private message = document.createElement('span')
  private action = document.createElement('button')
  private cancel: (() => void) | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private previousFocus: HTMLElement | null = null

  constructor() {
    this.element.className = 'operation-feedback'
    this.element.hidden = true
    this.message.setAttribute('role', 'status')
    this.action.type = 'button'
    this.action.addEventListener('click', () => {
      if (this.cancel) this.cancel()
      else this.dismiss()
    })
    this.element.append(this.message, this.action)
  }

  start(message: string, cancel: () => void) {
    clearTimeout(this.timer)
    this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    preserveViewport(() => {
      this.cancel = cancel
      this.element.hidden = false
      this.element.classList.remove('error')
      this.action.textContent = '取消'
      this.update(message)
    })
  }

  update(message: string) { preserveViewport(() => { this.message.textContent = message }) }

  finish(message: string, failed = false, dismissAfterMs?: number) {
    clearTimeout(this.timer)
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused !== document.body && !this.element.contains(focused)) this.previousFocus = focused
    preserveViewport(() => {
      this.cancel = null
      this.element.hidden = false
      this.element.classList.toggle('error', failed)
      this.action.textContent = '关闭'
      this.update(message)
    })
    if (!failed && dismissAfterMs !== undefined) this.timer = setTimeout(() => this.dismiss(), dismissAfterMs)
  }

  dismiss() {
    clearTimeout(this.timer)
    preserveViewport(() => {
      const ownsFocus = this.element.contains(document.activeElement)
      this.element.hidden = true
      if (ownsFocus && this.previousFocus?.isConnected && this.previousFocus.getClientRects().length) this.previousFocus.focus({ preventScroll: true })
    })
  }

  dispose() { clearTimeout(this.timer); this.element.remove() }
}
