import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
type TerminalProcess = { pid: number; kill(): void; onExit?: (listener: () => void) => { dispose(): void } }

/** Keeps the shell alive until Windows has located and terminated its descendants. */
export class ProcessTreeCleanup {
  private pending = new Set<Promise<void>>()

  terminate(proc: TerminalProcess) {
    const cleanup = this.close(proc)
    this.pending.add(cleanup)
    void cleanup.then(() => this.pending.delete(cleanup), () => this.pending.delete(cleanup))
  }

  private async close(proc: TerminalProcess) {
    let exited = false
    let resolveExit: () => void = () => {}
    const terminalExit = new Promise<void>((resolve) => { resolveExit = resolve })
    let exitListener: { dispose(): void } | undefined
    try {
      try { exitListener = proc.onExit?.(() => { exited = true; resolveExit() }) } catch { /* Still terminate if a native listener is already disposed. */ }
      if (process.platform === 'win32' && Number.isInteger(proc.pid) && proc.pid > 0) {
        const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
        await execFileAsync(taskkill, ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 })
      }
    } catch {
      // A terminal may exit naturally while its close request is being processed.
      try {
        process.kill(proc.pid, 0)
        console.error(`[pty:cleanup] Could not terminate process tree ${proc.pid}`)
      } catch { /* The root has already exited. */ }
    } finally {
      try { proc.kill() } catch { /* Release ConPTY even if its shell has already exited. */ }
      // Killing the shell tree is not the same as closing node-pty's output
      // socket/worker. Let its public exit event finish before Electron quits.
      if (exitListener && !exited) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([terminalExit, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2500) })])
        clearTimeout(timer)
        if (!exited) console.warn(`[pty:cleanup] Timed out waiting for terminal ${proc.pid} to close its output channel`)
      }
      try { exitListener?.dispose() } catch { /* A stale listener must not block other sessions. */ }
    }
  }

  async drain() {
    while (this.pending.size) await Promise.all([...this.pending])
    // Public onExit fires inside node-pty's socket/worker close callback. Do not
    // tear down Electron's native environment from that callback's microtasks.
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
