import { dialog, screen, type BrowserWindow } from 'electron'
import type { InstancePeer } from './InstancePeer'
import type { InstanceCommand, InstanceResult, WorkspaceSkin } from '../src/shared/instances'
import { clientSlots, workspaceArea } from './instanceLayout'
import { clientSize, dock, handle } from './nativeDock'
import { workspaceWindows } from './window'

export function rememberWindow(win: BrowserWindow) {
  const bounds = win.getNormalBounds()
  const [width, height] = win.getMinimumSize()
  const maximized = win.isMaximized()
  const minimized = win.isMinimized()
  workspaceWindows.add(win)
  return () => {
    workspaceWindows.delete(win)
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (win.isMaximized()) win.unmaximize()
    win.setMinimumSize(width, height)
    win.setBounds(bounds)
    if (maximized) win.maximize()
    if (minimized) win.minimize()
  }
}

export function joinWorkspace(win: BrowserWindow, owner: number, host: number) {
  const reset = rememberWindow(win)
  if (win.isMinimized()) win.restore()
  if (win.isMaximized()) win.unmaximize()
  win.setMinimumSize(1, 1)
  win.setSkipTaskbar(true)
  let child: ReturnType<typeof dock>
  try {
    child = dock(win, host, owner)
  } catch (error) {
    win.setSkipTaskbar(false)
    reset()
    throw error
  }
  win.webContents.send('instances:docked', true)
  // Independent terminals must stay accessible if the manager crashes.
  const timer = setInterval(() => {
    try { process.kill(owner, 0) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') release()
    }
  }, 2500)
  function release() {
    clearInterval(timer)
    if (win.isDestroyed() || !workspaceWindows.has(win)) return
    child.detach()
    win.webContents.send('instances:docked', false)
    win.setSkipTaskbar(false)
    reset()
  }
  return { owner, release, child }
}

export function bindWorkspace(win: BrowserWindow, peer: InstancePeer) {
  const owner = process.pid
  let restore: (() => void) | undefined
  let members = new Map<string, number>()
  let queue = Promise.resolve(0)
  let closing = false
  const send = async (id: string, command: InstanceCommand) => {
    const result = await peer.dispatch(id, command) as InstanceResult
    if (!result.ok) throw new Error(result.message)
  }
  // Keep minimize, page switches and release in order across independent processes.
  function enqueue(work: () => Promise<void>[]) {
    queue = queue.then(async () => (await Promise.allSettled(work())).filter(r => r.status === 'rejected').length)
    return queue
  }
  let covered = false
  let skin: WorkspaceSkin = 'aurora'
  let motion = true
  let solo = ''
  function layout() {
    const host = handle(win)
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    const size = clientSize(win)
    const slots = clientSlots(area, screen.getPrimaryDisplay().workArea, size)
    const y = Math.min(...slots.map(s => s.y))
    const full = { x: 0, y, width: size.width, height: size.height - y }
    const gap = skin !== 'classic' ? Math.round(4 * size.height / area.height) : 0
    return [...members].map(([id, index]) => {
      const visible = !covered && index >= 0 && (!solo || solo === id)
      const slot = solo ? full : slots[index]
      return send(id, {
        type: 'dock', owner, host, skin, motion, zoomed: id === solo,
        bounds: visible ? { x: slot.x + gap, y: slot.y + gap, width: slot.width - 2 * gap, height: slot.height - 2 * gap } : null
      })
    })
  }
  function followHost() {
    if (restore && !closing && !win.isMinimized()) void enqueue(layout)
  }
  win.on('resize', followHost)
  win.on('move', followHost)
  win.on('restore', followHost)
  win.prependListener('close', event => {
    if (closing) {
      event.preventDefault()
      return
    }
    if (!restore || !members.size) return
    event.preventDefault()
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning', title: '关闭工作台', message: '关闭工作台和全部 ' + members.size + ' 个终端？',
      detail: '所有页面中正在运行的任务都会终止。', buttons: ['取消', '全部关闭'], defaultId: 0, cancelId: 0
    })
    if (answer !== 1) return
    closing = true
    const ids = [...members.keys()]
    void enqueue(() => ids.map(id => send(id, { type: 'workspace', action: 'close', owner }))).then(() => {
      closing = false
      members.clear()
      if (!win.isDestroyed()) win.close()
    })
  })

  return (ids: string[] | null, page: number, force: boolean, modal: boolean, theme: WorkspaceSkin = 'aurora', animate = true, focus = '') => {
    if (closing) return Promise.resolve(0)
    covered = modal
    skin = theme
    motion = animate
    solo = focus
    const old = members
    if (!ids) {
      members = new Map()
      const reset = restore
      restore = undefined
      return enqueue(() => [...old.keys()].map(id => send(id, { type: 'workspace', action: 'release', owner }))).then(failed => {
        if (!restore) reset?.()
        return failed
      })
    }
    if (!restore || force) {
      restore ??= rememberWindow(win)
      if (win.isMaximized()) win.unmaximize()
      win.setBounds(workspaceArea(screen.getAllDisplays(), screen.getPrimaryDisplay().id))
    }
    const next = new Map<string, number>()
    ids.forEach((id, i) => {
      if (id) next.set(id, Math.floor(i / 6) === page ? i % 6 : -1)
    })
    members = next
    return enqueue(() => [
      ...[...old.keys()].filter(id => !next.has(id)).map(id => send(id, { type: 'workspace', action: 'release', owner }).catch(() => {})),
      ...layout()
    ])
  }
}
