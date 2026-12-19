import { registerInputShortcut } from '../shortcuts'
import { shortcutLabel } from '../shortcuts/bindings'
import { DraftAttachments } from './DraftAttachments'
import type { ImageAttachment, InputDraft } from '../shared/images'
import { prepareLayoutChange } from '../core/LayoutChanges'

let nextId = 0

/** Owns only the unsent draft. The host decides where and how submitted text is delivered. */
export class InputEditor {
  readonly element = document.createElement('div')
  readonly textarea = document.createElement('textarea')
  private submitButton = document.createElement('button')
  private terminalButton = document.createElement('button')
  private unregister: () => void
  private submitting = false
  private disposed = false
  private error = document.createElement('div')
  private attachments: DraftAttachments

  constructor(private send: (draft: InputDraft) => Promise<boolean>, onTerminal: () => void) {
    this.attachments = new DraftAttachments((message) => this.showError(message), () => { prepareLayoutChange(); this.error.hidden = true })
    this.element.className = 'input-editor'
    this.element.hidden = true
    this.textarea.className = 'input-editor-text'
    this.textarea.placeholder = '输入消息…'
    this.textarea.setAttribute('aria-label', '待发送文字')
    this.textarea.rows = 3
    this.textarea.spellcheck = false
    this.submitButton.className = 'input-editor-send'
    this.submitButton.textContent = '发送'
    this.submitButton.title = shortcutLabel('input.submit')
    this.submitButton.addEventListener('click', () => { void this.submit() })
    const terminal = this.terminalButton
    terminal.className = 'input-editor-terminal'
    terminal.textContent = '终端输入'
    terminal.title = shortcutLabel('input.toggle')
    terminal.addEventListener('click', onTerminal)
    const actions = document.createElement('div')
    actions.className = 'input-editor-actions'
    actions.append(this.submitButton, terminal)
    this.error.className = 'input-editor-error'
    this.error.setAttribute('role', 'status')
    this.error.hidden = true
    this.element.append(this.attachments.element, this.textarea, actions)
    this.element.append(this.error)
    this.textarea.addEventListener('paste', (event) => this.attachments.handlePaste(event))
    this.textarea.addEventListener('input', () => { if (!this.error.hidden) { prepareLayoutChange(); this.error.hidden = true } })
    const instance = `editor-${++nextId}`
    const handlers = [
      registerInputShortcut('input.submit', this.textarea, () => { void this.submit() }, instance),
      registerInputShortcut('input.selectAll', this.textarea, () => this.textarea.select(), instance)
    ]
    this.unregister = () => handlers.forEach((off) => off())
  }

  private async submit() {
    if (this.submitting || this.disposed || (!this.textarea.value.trim() && !this.attachments.items.length && !this.attachments.loading)) return
    const ownedFocus = this.element.contains(document.activeElement)
    this.submitting = true
    this.element.setAttribute('aria-busy', 'true')
    this.submitButton.textContent = '发送中…'
    this.terminalButton.disabled = true
    this.textarea.readOnly = true
    this.submitButton.disabled = true
    this.attachments.setDisabled(true)
    prepareLayoutChange()
    this.error.hidden = true
    try {
      await this.attachments.ready()
      if (this.disposed) return
      if (!this.textarea.value.trim() && !this.attachments.items.length) return
      if (await this.send({ text: this.textarea.value, attachments: [...this.attachments.items] }) && !this.disposed) {
        // Assigning value starts a fresh edit history; sent drafts cannot be undone into the next prompt.
        this.textarea.value = ''
        this.attachments.clear()
      } else if (!this.disposed) {
        this.showError('暂时无法发送，内容已保留')
      }
    } catch (error) {
      if (!this.disposed) {
        this.showError(error instanceof Error ? error.message : '发送失败，内容已保留')
      }
    } finally {
      this.submitting = false
      this.element.removeAttribute('aria-busy')
      this.submitButton.textContent = '发送'
      this.terminalButton.disabled = false
      this.textarea.readOnly = false
      this.submitButton.disabled = false
      this.attachments.setDisabled(false)
      const focusLostToDisabledButton = ownedFocus && document.activeElement === document.body
      if (!this.disposed && !this.element.hidden && (this.element.contains(document.activeElement) || focusLostToDisabledButton)) this.focus()
    }
  }

  showError(message: string) { prepareLayoutChange(); this.error.textContent = message; this.error.hidden = false }
  addImage(image: ImageAttachment) { this.attachments.add(image) }

  get isSubmitting() { return this.submitting }
  show(visible: boolean) { prepareLayoutChange(); this.element.hidden = !visible; this.attachments.setVisible(visible) }
  focus() { this.textarea.focus({ preventScroll: true }) }
  hasFocus() { return document.activeElement === this.textarea }
  undo() { if (this.hasFocus() && !this.submitting) document.execCommand('undo') }
  redo() { if (this.hasFocus() && !this.submitting) document.execCommand('redo') }

  dispose() {
    this.disposed = true
    this.unregister()
    this.attachments.dispose()
    this.element.remove()
  }
}
