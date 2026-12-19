import { registerInputShortcut } from '../shortcuts'
import { preserveViewport } from '../core/LayoutChanges'

/** The view delegates directory validation and terminal creation to its caller. */
export class WorkspaceBar {
  private input: HTMLInputElement
  private buttons: HTMLButtonElement[]
  private error: HTMLElement
  private busy = false
  private appliedValue: string
  private events = new AbortController()
  private unregister: () => void

  constructor(private onApply: (cwd: string) => Promise<string>, initial = '', private reveal: () => void = () => {}) {
    const bar = document.getElementById('workspace-bar')!
    this.input = bar.querySelector('input')!
    this.input.value = initial
    this.appliedValue = initial
    this.buttons = [...bar.querySelectorAll<HTMLButtonElement>('[data-act]')]
    this.error = document.getElementById('workspace-error')!
    const { signal } = this.events
    this.input.addEventListener('input', () => this.clearError(), { signal })
    bar.querySelector('[data-act="browse"]')!.addEventListener('click', () => void this.apply(true), { signal })
    bar.querySelector('[data-act="go"]')!.addEventListener('click', () => void this.apply(), { signal })
    this.unregister = registerInputShortcut('workspace.save', this.input, () => void this.apply())
  }

  get canCollapse() { return !this.busy && this.error.hidden && this.input.value === this.appliedValue }

  dispose() { this.events.abort(); this.unregister() }

  showError(error: unknown) {
    preserveViewport(() => {
      this.reveal()
      const message = error instanceof Error ? error.message : String(error)
      this.error.textContent = message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
      this.error.hidden = false
      this.input.setAttribute('aria-invalid', 'true')
    })
  }

  private clearError() {
    preserveViewport(() => {
      this.error.hidden = true
      this.error.textContent = ''
      this.input.removeAttribute('aria-invalid')
    })
  }

  private async apply(browse = false) {
    if (this.busy) return
    this.busy = true
    this.clearError()
    this.input.disabled = true
    for (const button of this.buttons) button.disabled = true
    try {
      if (browse) {
        const picked = await window.spark.pickFolder()
        if (!picked) return
        this.input.value = picked
      }
      this.input.value = await this.onApply(this.input.value)
      this.appliedValue = this.input.value
    }
    catch (error) { this.showError(error) }
    finally {
      this.busy = false
      this.input.disabled = false
      for (const button of this.buttons) button.disabled = false
    }
  }
}
