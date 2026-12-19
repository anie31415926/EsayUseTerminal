import { BrowserWindow, screen, shell, type Rectangle } from 'electron'
import { createMainWindow, loadWindowState, saveWindowState, type WindowState } from './window'
import { killWindowSessions } from './ptyService'
import { reportLifecycle } from './lifecycleLog'

/** Each window owns its terminals and startup pack; application services are registered once. */
export class WindowManager {
  private windows = new Map<number, { window: BrowserWindow; autoPackId: string }>()

  constructor(
    private createWindow: (state: WindowState) => BrowserWindow = createMainWindow,
    private onEmpty: () => void = () => {}
  ) {}

  create(autoPackId = '', tile?: Rectangle): BrowserWindow {
    const source = BrowserWindow.getFocusedWindow() ?? [...this.windows.values()].at(-1)?.window
    let state: WindowState = tile ? { bounds: tile, tiled: true } : loadWindowState()
    if (!tile && source && !source.isDestroyed()) {
      const bounds = source.getNormalBounds()
      const area = screen.getDisplayMatching(bounds).workArea
      const width = Math.min(bounds.width, area.width)
      const height = Math.min(bounds.height, area.height)
      state = { bounds: {
        x: Math.max(area.x, Math.min(bounds.x + 28, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(bounds.y + 28, area.y + area.height - height)),
        width, height
      } }
    }
    const win = this.createWindow(state)
    const ownerId = win.webContents.id
    this.windows.set(ownerId, { window: win, autoPackId })
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    win.on('close', (event) => {
      if (event.defaultPrevented) return
      reportLifecycle('window-close-requested', `owner=${ownerId}`)
      if (!tile) saveWindowState(win)
      // A hung renderer must not hold a user-requested close indefinitely.
      closeTimer ??= setTimeout(() => { if (!win.isDestroyed()) win.destroy() }, 2000)
    })
    win.webContents.on('will-prevent-unload', (event) => event.preventDefault())
    win.on('closed', () => {
      clearTimeout(closeTimer)
      try { killWindowSessions(ownerId) }
      finally {
        this.windows.delete(ownerId)
        reportLifecycle('window-closed', `remaining=${this.windows.size}`)
        if (!this.windows.size) this.onEmpty()
      }
    })
    win.webContents.setWindowOpenHandler(({ url }) => {
      try { if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url) } catch { /* Ignore invalid links. */ }
      return { action: 'deny' }
    })
    return win
  }

  autoPackFor(ownerId: number): string { return this.windows.get(ownerId)?.autoPackId ?? '' }

  takeAutoPackFor(ownerId: number): string {
    const entry = this.windows.get(ownerId)
    if (!entry) return ''
    const id = entry.autoPackId
    entry.autoPackId = ''
    return id
  }
}
