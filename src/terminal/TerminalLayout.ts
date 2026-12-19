import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import { bus } from '../core/EventBus'
import { ViewportCheckpoint } from './ViewportCheckpoint'
import { observeInput } from './observeInput'

/** Fits one visible session and preserves the history being read across reflow. */
export class TerminalLayout {
  private observer: ResizeObserver
  private observedScreen: Element | null = null
  private frame: number | null = null
  private settleFrame: number | null = null
  private position: ViewportCheckpoint | null = null
  private resizeTimer: ReturnType<typeof setTimeout> | undefined
  private resizeDeadline = 0
  private redrawing = false
  private disposed = false
  private disposers: (() => void)[]

  constructor(private host: HTMLElement, private term: Terminal, private fit: FitAddon) {
    this.observer = new ResizeObserver(() => this.schedule())
    this.observer.observe(host)
    document.fonts.addEventListener('loadingdone', this.onFontsLoaded)
    window.addEventListener('focus', this.onWindowFocus)
    window.addEventListener('blur', this.onWindowBlur)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    host.addEventListener('wheel', this.onWheel, { capture: true, passive: false })
    host.addEventListener('mousedown', this.onPointerFocus, true)
    host.addEventListener('keydown', this.onScrollKey, true)
    const bufferChange = term.buffer.onBufferChange(() => this.releasePosition())
    const clear = term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (this.resizeDeadline && [2, 3].includes(Number(params[0]))) this.redrawing = true
      return false
    })
    const parsed = term.onWriteParsed(() => this.onOutputParsed())
    const input = observeInput(term, () => this.releasePosition())
    this.disposers = [
      bus.on('layout:changing', () => this.schedule()),
      bus.on('viewport:scroll-intent', ({ host }) => { if (host === this.host) this.releasePosition() }),
      () => bufferChange.dispose(), () => clear.dispose(), () => parsed.dispose(), () => input.dispose()
    ]
  }

  private onFontsLoaded = () => this.schedule()
  private onWindowFocus = () => this.schedule()
  private onWindowBlur = () => { if (this.isVisible()) this.capturePosition() }
  private onVisibilityChange = () => {
    if (document.hidden) this.onWindowBlur()
    else this.schedule()
  }
  private wheelRemainder = 0
  private onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.deltaY === 0) return
    this.releasePosition()
    if (this.term.buffer.active.type !== 'normal' || this.term.buffer.active.baseY === 0 || event.shiftKey) return
    // Keep normal-buffer history local even when a TUI requests mouse reporting.
    // Scrolling synchronously also prevents the next PTY chunk capturing the old DOM scroll position.
    event.preventDefault()
    event.stopPropagation()
    const rowHeight = this.term.element?.querySelector('.xterm-screen')?.clientHeight ?? 0
    const pixelsPerLine = rowHeight > 0 ? rowHeight / this.term.rows : 20
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * this.term.rows : event.deltaY / pixelsPerLine
    this.wheelRemainder += lines
    const whole = Math.trunc(this.wheelRemainder)
    this.wheelRemainder -= whole
    if (whole) this.term.scrollLines(whole)
  }
  private onPointerFocus = () => this.schedule()
  private onScrollKey = (event: KeyboardEvent) => {
    if (event.shiftKey && ['PageUp', 'PageDown', 'Home', 'End'].includes(event.code)) this.releasePosition()
  }

  private isVisible() {
    return this.host.isConnected && this.host.clientWidth > 0 && this.host.clientHeight > 0
  }

  private capturePosition() {
    this.position ??= new ViewportCheckpoint(this.term)
  }

  private restorePosition() {
    if (this.isVisible()) this.position?.restore()
  }

  private releasePosition() {
    if (this.settleFrame !== null) cancelAnimationFrame(this.settleFrame)
    this.settleFrame = null
    clearTimeout(this.resizeTimer)
    this.resizeDeadline = 0
    this.redrawing = false
    this.position?.dispose()
    this.position = null
  }

  schedule() {
    if (this.disposed || !this.term.element || !this.isVisible()) return
    const screen = this.term.element.querySelector('.xterm-screen')
    if (screen && screen !== this.observedScreen) {
      this.observedScreen = screen
      // Font/DPI measurement may finish after the host resize and initial fit.
      this.observer.observe(screen)
    }
    this.capturePosition()
    if (this.settleFrame !== null) cancelAnimationFrame(this.settleFrame)
    this.settleFrame = null
    if (this.frame !== null) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      // Hidden tabs retain their checkpoint until they become visible again.
      if (!this.isVisible()) return
      this.capturePosition()
      const { cols, rows } = this.term
      this.fit.fit()
      if (cols !== this.term.cols || rows !== this.term.rows) this.watchResizeRedraw()
      this.restorePosition()
      this.term.refresh(0, this.term.rows - 1)
      this.settle(2)
    })
  }

  private settle(frames: number) {
    this.settleFrame = requestAnimationFrame(() => {
      this.settleFrame = null
      if (!this.isVisible()) return
      this.restorePosition()
      if (frames > 1) this.settle(frames - 1)
      else if (!this.resizeDeadline) this.releasePosition()
    })
  }

  private watchResizeRedraw() {
    this.resizeDeadline = performance.now() + 5000
    this.redrawing = false
    this.finishAfterQuiet(1500)
  }

  private onOutputParsed() {
    if (!this.position || !this.resizeDeadline || !this.redrawing) return
    // Native TUI resize redraws may stream across many frames, after fit is done.
    if (this.settleFrame === null) this.settle(1)
    this.finishAfterQuiet(200)
  }

  private finishAfterQuiet(delayMs: number) {
    clearTimeout(this.resizeTimer)
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined
      this.resizeDeadline = 0
      this.redrawing = false
      if (!this.isVisible()) return
      this.restorePosition()
      this.releasePosition()
    }, Math.max(0, Math.min(delayMs, this.resizeDeadline - performance.now())))
  }

  /** Capture before parsing: a TUI can clear/replay history without any resize. */
  writeOutput(data: string) {
    if (this.disposed) return
    this.capturePosition()
    if (!this.resizeDeadline) this.resizeDeadline = performance.now() + 5000
    this.term.write(data, () => {
      if (this.disposed) return
      this.restorePosition()
      if (this.position) {
        if (this.settleFrame === null) this.settle(1)
        this.finishAfterQuiet(200)
      }
    })
  }

  /** Restore the latest output position after an external input submission. */
  followLatestOutput() {
    if (this.disposed || this.term.buffer.active.type !== 'normal') return
    this.releasePosition()
    this.term.scrollToBottom()
    this.schedule()
  }

  setFontSize(size: number) {
    // Capture the viewport before xterm changes font metrics and reflows its buffer.
    this.schedule()
    this.term.options.fontSize = size
  }

  dispose() {
    this.disposed = true
    this.observer.disconnect()
    document.fonts.removeEventListener('loadingdone', this.onFontsLoaded)
    window.removeEventListener('focus', this.onWindowFocus)
    window.removeEventListener('blur', this.onWindowBlur)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.host.removeEventListener('wheel', this.onWheel, true)
    this.host.removeEventListener('mousedown', this.onPointerFocus, true)
    this.host.removeEventListener('keydown', this.onScrollKey, true)
    this.disposers.forEach((dispose) => dispose())
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.releasePosition()
  }
}
