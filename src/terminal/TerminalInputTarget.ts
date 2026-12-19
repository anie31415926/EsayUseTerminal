import type { Terminal } from '@xterm/xterm'
import { CODEX_EDITOR_CAPABILITY_OSC } from '../shared/codex'
import { GEMINI_CAPABILITY_OSC } from '../shared/gemini'

/** Tracks application capabilities separately from shell identity and input UI. */
export class TerminalInputTarget {
  private app = ''
  private gemini = false
  private editor = false
  private state = ''
  private disposables: { dispose(): void }[]

  constructor(private term: Terminal) {
    this.disposables = [
      term.parser.registerOscHandler(CODEX_EDITOR_CAPABILITY_OSC, (data) => {
        this.editor = data === 'editor=spark'
        this.state = ''
        return true
      }),
      term.parser.registerOscHandler(GEMINI_CAPABILITY_OSC, (data) => {
        this.gemini = data === 'app=gemini'
        return true
      }),
      term.parser.registerOscHandler(7501, (data) => {
        const fields = new Map(data.split(':').map((part) => part.split('=', 2) as [string, string]))
        this.app = fields.get('app') ?? ''
        if (this.app === 'codex') this.state = fields.get('state') ?? ''
        return false
      }),
      term.onWriteParsed(() => { if (!term.modes.bracketedPasteMode) this.app = '' })
    ]
  }

  supportsImages() { return (this.app === 'codex' || this.editor || this.gemini) && this.term.modes.bracketedPasteMode }
  // The shell adapter owns this capability for the whole Codex process. Opening
  // an external editor temporarily disables bracketed paste and clears app state.
  supportsDraftEditor() { return this.editor && this.term.modes.bracketedPasteMode }
  isDraftReady() { return this.supportsDraftEditor() && this.state === 'idle' }
  isGemini() { return this.gemini && this.term.modes.bracketedPasteMode }
  dispose() { this.disposables.forEach((item) => item.dispose()) }
}
