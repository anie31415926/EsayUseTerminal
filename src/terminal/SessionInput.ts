import type { Terminal } from '@xterm/xterm'
import { InputEditor } from '../ui/InputEditor'
import { TerminalInputTarget } from './TerminalInputTarget'
import type { InputDraft } from '../shared/images'
import { observeInput } from './observeInput'

/** Adapts a local draft editor to a live terminal without exposing PTY details to the UI. */
export class SessionInput {
  private editor: InputEditor | null = null
  private enabled = false
  private active = false
  private preferEditor = true
  private disposed = false
  private cancelSend: (() => void) | null = null
  private target: TerminalInputTarget

  constructor(
    private term: Terminal,
    private write: (data: string) => void,
    private isAlive: () => boolean,
    private beforeLayoutChange: () => void,
    private afterSubmit: () => void,
    private replaceDraft?: (text: string) => Promise<void>
  ) {
    this.target = new TerminalInputTarget(term)
  }

  enable(active: boolean) {
    if (this.disposed) return
    if (!this.editor) {
      this.editor = new InputEditor((text) => this.submit(text), () => this.toggle())
      this.editor.textarea.addEventListener('focus', () => { this.preferEditor = true })
      document.getElementById('statusbar')!.before(this.editor.element)
    }
    this.preferEditor = true
    this.enabled = true
    this.show(active)
    if (active) this.editor.focus()
  }

  toggle() {
    if (this.editor?.isSubmitting) return
    if (!this.editor || !this.enabled) this.enable(this.active)
    else {
      this.beforeLayoutChange()
      this.enabled = false
      this.term.focus()
      this.editor.show(false)
    }
  }

  show(active: boolean) {
    this.active = active
    if (this.editor) this.beforeLayoutChange()
    this.editor?.show(active && this.enabled)
  }

  focus(): boolean {
    if (!this.enabled || !this.editor || !this.preferEditor) return false
    this.editor.focus()
    return true
  }

  hasFocus() { return !!this.editor?.hasFocus() && this.enabled }
  useTerminalFocus() { this.preferEditor = false }
  rememberFocus() {
    if (document.activeElement === this.term.textarea) this.preferEditor = false
    else if (this.hasFocus()) this.preferEditor = true
  }
  get isSubmitting() { return !!this.editor?.isSubmitting }
  supportsDraftEditor() { return this.target.supportsDraftEditor() }
  isDraftReady() { return this.target.isDraftReady() }
  isGemini() { return this.target.isGemini() }
  undo() { this.editor?.undo() }
  redo() { this.editor?.redo() }

  async pasteScreenshot(): Promise<boolean> {
    let image
    try { image = await window.spark.images?.paste() }
    catch (error) {
      if (!this.disposed && this.isAlive()) {
        this.enable(this.active)
        this.editor!.showError(error instanceof Error ? error.message : '无法读取截图，请重新复制后粘贴')
      }
      return true
    }
    if (!image) return false
    if (this.disposed || !this.isAlive()) {
      void window.spark.images.release([image.id]).catch(() => {})
      return true
    }
    this.enable(this.active)
    this.editor!.addImage(image)
    return true
  }

  private async submit({ text, attachments }: InputDraft): Promise<boolean> {
    if (this.disposed || !this.isAlive()) return false
    const bracketed = this.term.modes.bracketedPasteMode
    const canContinue = () => !this.disposed && this.isAlive() && this.term.modes.bracketedPasteMode === bracketed
      && (!attachments.length || this.target.supportsImages())
    if (attachments.length && !this.target.supportsImages()) throw new Error('请先进入 Codex / Gemini 再发送附件，附件和文字已保留')
    if (!bracketed && /[\r\n]/.test(text)) throw new Error('当前终端不支持整段多行输入，未发送；请进入 Codex / Gemini 或改为单行命令')
    if (this.target.supportsImages() && !this.target.supportsDraftEditor() && /[\r\n]/.test(text)) {
      throw new Error('当前 Codex 未启用完整草稿接口，未发送多行文本；请使用本应用的 PowerShell 启动 Codex')
    }
    const images = attachments.filter((item) => 'preview' in item)
    const videos = attachments.filter((item) => 'file' in item)
    // Video is a local file reference in the prompt, not a native image paste.
    if (videos.length) {
      const paths = videos.map(({ path }) => `"${path}"`).join(' ')
      text = [text, `视频文件：${paths}`].filter(Boolean).join(this.target.supportsDraftEditor() ? '\n' : ' ')
    }
    const cached = attachments.flatMap(({ id }) => id ? [id] : [])
    if (cached.length) await window.spark.images.retain(cached)
    if (!canContinue()) return false
    const nativeDraft = !!text && this.target.supportsDraftEditor() && !!this.replaceDraft
    if (nativeDraft) await this.replaceDraft!(text)
    for (const image of images) {
      if (!canContinue()) return false
      // Codex's composer recognizes a single quoted image path as a native attachment.
      this.term.paste(`"${image.path}"`)
      if (!await this.waitForPaste()) return false
    }
    if (!canContinue()) return false
    if (text && !nativeDraft) this.term.paste(text)
    // Native transfer already acknowledges save, helper exit and composer redraw.
    if ((!nativeDraft || images.length) && !await this.waitForPaste()) return false
    if (!canContinue()) return false
    this.write('\r')
    this.afterSubmit()
    return true
  }

  private waitForPaste(): Promise<boolean> {
    // Enter must be a separate input event, after the application consumes the bracketed paste.
    return new Promise<boolean>((resolve) => {
      const finish = (ready: boolean) => {
        clearTimeout(timer)
        input.dispose()
        this.cancelSend = null
        resolve(ready)
      }
      const timer = setTimeout(() => finish(true), 250)
      const input = observeInput(this.term, () => finish(false))
      this.cancelSend = () => finish(false)
    })
  }

  dispose() {
    this.disposed = true
    this.cancelSend?.()
    this.target.dispose()
    this.editor?.dispose()
  }
}
