interface ShutdownActions {
  cleanup: () => Promise<void>
  quit: () => void
  exit: (code: number) => void
  report: (phase: string, detail?: string) => void
}

/** One bounded shutdown path, shared by the last window and explicit quit. */
export class ApplicationShutdown {
  private state: 'running' | 'cleaning' | 'quitting' | 'exited' = 'running'
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private actions: ShutdownActions, private cleanupMs = 9000, private quitMs = 3000) {}

  get started() { return this.state !== 'running' }
  get readyToQuit() { return this.state === 'quitting' || this.state === 'exited' }

  request() {
    if (this.started) return
    this.state = 'cleaning'
    this.actions.report('cleanup-started')
    this.timer = setTimeout(() => this.forceExit('cleanup-timeout'), this.cleanupMs)
    // Catch synchronous cleanup errors too; neither kind may strand an invisible app.
    void Promise.resolve().then(() => this.actions.cleanup()).then(() => {
      if (this.state !== 'cleaning') return
      clearTimeout(this.timer)
      this.state = 'quitting'
      this.actions.report('cleanup-completed')
      this.timer = setTimeout(() => this.forceExit('quit-timeout'), this.quitMs)
      this.actions.quit()
    }).catch((error: unknown) => {
      if (this.state === 'exited') return
      this.actions.report('cleanup-failed', String(error))
      this.forceExit('cleanup-failed')
    })
  }

  private forceExit(reason: string) {
    if (this.state === 'exited') return
    this.state = 'exited'
    clearTimeout(this.timer)
    this.actions.report(reason)
    this.actions.exit(1)
  }

  finished() {
    this.state = 'exited'
    clearTimeout(this.timer)
    this.actions.report('exited')
  }
}
