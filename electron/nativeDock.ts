import type { BrowserWindow, Rectangle } from 'electron'
import koffi from 'koffi'

// HWND values come from Electron, not from titles or desktop enumeration.
export function handle(win: BrowserWindow) {
  const data = win.getNativeWindowHandle()
  return data.length === 8 ? Number(data.readBigUInt64LE()) : data.readUInt32LE()
}

function windowsApi() {
  const lib = koffi.load('user32.dll')
  const rect = koffi.struct({ left: 'int', top: 'int', right: 'int', bottom: 'int' })
  return {
    parent: lib.func('GetParent', 'uintptr_t', ['uintptr_t']),
    activate: lib.func('SetActiveWindow', 'uintptr_t', ['uintptr_t']),
    setOwner: lib.func(process.arch === 'ia32' ? 'SetWindowLongW' : 'SetWindowLongPtrW', 'uintptr_t', ['uintptr_t', 'int', 'uintptr_t']),
    toScreen: lib.func('ClientToScreen', 'int', ['uintptr_t', koffi.inout(koffi.pointer(koffi.struct({ x: 'int', y: 'int' })))]),
    style: lib.func('GetWindowLongW', 'uint32', ['uintptr_t', 'int']),
    setStyle: lib.func('SetWindowLongW', 'uint32', ['uintptr_t', 'int', 'uint32']),
    position: lib.func('SetWindowPos', 'int', ['uintptr_t', 'uintptr_t', 'int', 'int', 'int', 'int', 'uint32']),
    process: lib.func('GetWindowThreadProcessId', 'uint32', ['uintptr_t', koffi.out(koffi.pointer('uint32'))]),
    minimized: lib.func('IsIconic', 'int', ['uintptr_t']),
    visible: lib.func('IsWindowVisible', 'int', ['uintptr_t']),
    client: lib.func('GetClientRect', 'int', ['uintptr_t', koffi.out(koffi.pointer(rect))]),
    bounds: lib.func('GetWindowRect', 'int', ['uintptr_t', koffi.out(koffi.pointer(rect))])
  }
}
let api: ReturnType<typeof windowsApi> | undefined

export function clientSize(win: BrowserWindow) {
  const user = api ??= windowsApi()
  const size = { right: 0, bottom: 0 }
  if (!user.client(handle(win), size)) throw new Error('无法读取工作台尺寸')
  return { width: size.right, height: size.bottom }
}

export function dock(win: BrowserWindow, host: number, owner: number) {
  const user = api ??= windowsApi()
  const child = handle(win)
  const pid = [0]
  user.process(host, pid)
  if (pid[0] !== owner || owner === process.pid) throw new Error('工作台窗口已失效')
  const style = user.style(child, -16)
  // An owned WS_POPUP stays above its host but retains its own activation and IME.
  // WS_CHILD instead routes activation to the manager, bypassing Chromium's blur.
  const popupStyle = ((style & ~0x40cf0000) | 0x80000000) >>> 0
  user.setStyle(child, -16, popupStyle)
  const previousOwner = user.setOwner(child, -8, host)
  if (user.parent(child) !== host) {
    user.setStyle(child, -16, style)
    throw new Error('无法嵌入工作台')
  }
  return {
    host,
    focus() {
      if (user.parent(child) !== host || !user.visible(child) || user.minimized(host)) return
      if (!win.isFocused()) user.activate(child)
    },
    layout(bounds: Rectangle | null) {
      if (user.parent(child) !== host) throw new Error('工作台连接已断开')
      const point = { x: bounds?.x ?? 0, y: bounds?.y ?? 0 }
      if (bounds && !user.toScreen(host, point)) throw new Error('无法读取工作台位置')
      const { width, height } = bounds ?? { width: 0, height: 0 }
      const flags = bounds ? 0x0070 : 0x0097 // NOACTIVATE | FRAMECHANGED | SHOW, or HIDE without moving
      if (!user.position(child, 0, point.x, point.y, width, height, flags)) throw new Error('无法更新工作台布局')
    },
    state() {
      const rect = { left: 0, top: 0, right: 0, bottom: 0 }
      user.bounds(child, rect)
      return { attached: user.parent(child) === host, visible: !!user.visible(child), minimized: !!user.minimized(host), ...rect }
    },
    detach() {
      user.setOwner(child, -8, previousOwner)
      user.setStyle(child, -16, style)
      user.position(child, 0, 0, 0, 0, 0, 0x0073)
    }
  }
}
