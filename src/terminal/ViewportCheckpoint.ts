import type { IMarker, Terminal } from '@xterm/xterm'

/** A marker survives reflow; a text anchor also survives applications rebuilding scrollback. */
export class ViewportCheckpoint {
  private buffer: Terminal['buffer']['active']
  private marker: IMarker | undefined
  private text = ''
  private ratio = 0
  private offset = 0
  private readonly columns: number
  private readonly followsOutput: boolean

  constructor(private term: Terminal) {
    const buffer = this.buffer = term.buffer.active
    this.columns = term.cols
    this.followsOutput = buffer.type === 'normal' && buffer.viewportY === buffer.baseY
    if (buffer.type !== 'normal' || this.followsOutput) return
    this.marker = term.registerMarker(buffer.viewportY - buffer.baseY - buffer.cursorY)
    this.ratio = buffer.viewportY / Math.max(1, buffer.baseY)
    let start = buffer.viewportY
    while (start > 0 && buffer.getLine(start)?.isWrapped) start--
    this.text = this.logicalLine(start)
    while (!this.text && start + 1 < buffer.length) this.text = this.logicalLine(++start)
    this.offset = buffer.viewportY - start
  }

  private logicalLine(start: number) {
    let text = this.buffer.getLine(start)?.translateToString(false) ?? ''
    for (let line = start + 1; line < this.buffer.length && this.buffer.getLine(line)?.isWrapped; line++) {
      text += this.buffer.getLine(line)!.translateToString(false)
    }
    return text.trimEnd()
  }

  restore() {
    if (this.term.buffer.active !== this.buffer || this.buffer.type !== 'normal') return
    if (this.followsOutput) { this.term.scrollToBottom(); return }
    if (this.marker && !this.marker.isDisposed) { this.term.scrollToLine(this.marker.line); return }
    if (!this.text) return
    // CSI 3 J disposes xterm markers. Relocate the same logical line after redraw,
    // choosing the nearest relative occurrence when a transcript repeats a line.
    let best = -1
    let distance = Infinity
    const target = this.ratio * this.buffer.baseY
    for (let line = 0; line < this.buffer.length; line++) {
      if (this.buffer.getLine(line)?.isWrapped) continue
      if (this.logicalLine(line) !== this.text) continue
      if (Math.abs(line - target) < distance) { best = line; distance = Math.abs(line - target) }
    }
    if (best < 0) return
    const offset = this.offset > 0 ? Math.floor(this.offset * this.columns / this.term.cols) : this.offset
    const line = Math.max(0, best + offset)
    this.marker = this.term.registerMarker(line - this.buffer.baseY - this.buffer.cursorY)
    this.term.scrollToLine(line)
  }

  dispose() { this.marker?.dispose() }
}
