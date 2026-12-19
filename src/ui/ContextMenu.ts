import type { TerminalSession } from '../terminal/TerminalSession'
import { bus } from '../core/EventBus'
import { registerShortcut } from '../shortcuts'
import { shortcutLabel } from '../shortcuts/bindings'

export interface MenuItem {
  label: string
  shortcut?: string
  action: () => void
  disabled?: boolean
}
export type MenuEntry = MenuItem | 'separator'
let closePreviousMenu: (() => void) | undefined

/**
 * 通用浮层菜单：靠视口边缘自动夹取，点外部 / Esc / 窗口缩放即关闭。
 * 终端右键菜单与标签右键菜单共用同一套样式与关闭逻辑，避免两份实现漂移。
 */
export function showMenu(entries: MenuEntry[], x: number, y: number) {
  closePreviousMenu?.()

  const menu = document.createElement('div')
  menu.className = 'context-menu'
  menu.setAttribute('role', 'menu')
  menu.tabIndex = -1
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  menu.style.visibility = 'hidden'
  menu.style.left = '0px'
  menu.style.top = '0px'

  for (const entry of entries) {
    if (entry === 'separator') {
      const sep = document.createElement('div')
      sep.className = 'separator'
      menu.appendChild(sep)
      continue
    }
    const btn = document.createElement('button')
    btn.setAttribute('role', 'menuitem')
    btn.tabIndex = -1
    const label = document.createElement('span')
    label.textContent = entry.label
    btn.appendChild(label)
    if (entry.shortcut) {
      const sc = document.createElement('span')
      sc.className = 'shortcut'
      sc.textContent = entry.shortcut
      btn.appendChild(sc)
    }
    if (entry.disabled) {
      btn.disabled = true
    } else {
      btn.addEventListener('click', () => { close(); entry.action() })
    }
    menu.appendChild(btn)
  }

  document.body.appendChild(menu)

  // 先挂到 DOM 量真实尺寸，再夹进视口（右侧 / 底部自动翻转）
  const w = menu.offsetWidth
  const h = menu.offsetHeight
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 8))}px`
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 8))}px`
  menu.style.visibility = ''

  const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  const move = (index: number) => {
    const button = buttons[(index + buttons.length) % buttons.length]
    if (!button) return
    button.focus({ preventScroll: true })
    const item = button.getBoundingClientRect()
    const bounds = menu.getBoundingClientRect()
    if (item.top < bounds.top + 4) menu.scrollTop += item.top - bounds.top - 4
    else if (item.bottom > bounds.bottom - 4) menu.scrollTop += item.bottom - bounds.bottom + 4
  }
  function close(restoreFocus = true) {
    const ownedFocus = menu.contains(document.activeElement)
    menu.remove()
    unregister.forEach((off) => off())
    if (closePreviousMenu === close) closePreviousMenu = undefined
    document.removeEventListener('mousedown', onDoc, true)
    window.removeEventListener('resize', onResize)
    window.removeEventListener('blur', onBlur)
    if (restoreFocus && ownedFocus && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
  }
  function onDoc(ev: MouseEvent) {
    if (!menu.contains(ev.target as Node)) close(false)
  }
  const onResize = () => close()
  const onBlur = () => close(false)
  const options = { allowInEditable: true, priority: 100, when: () => menu.contains(document.activeElement) }
  const unregister = [
    registerShortcut('menu.close', { ...options, run: () => close() }),
    registerShortcut('menu.next', { ...options, run: () => move(buttons.indexOf(document.activeElement as HTMLButtonElement) + 1) }),
    registerShortcut('menu.previous', { ...options, run: () => move(buttons.indexOf(document.activeElement as HTMLButtonElement) - 1) }),
    registerShortcut('menu.first', { ...options, run: () => move(0) }),
    registerShortcut('menu.last', { ...options, run: () => move(buttons.length - 1) }),
    registerShortcut('menu.activate', { ...options, repeat: false, run: () => (document.activeElement as HTMLButtonElement)?.click() })
  ]
  closePreviousMenu = close
  document.addEventListener('mousedown', onDoc, true)
  window.addEventListener('resize', onResize)
  window.addEventListener('blur', onBlur)
  if (buttons.length) move(0)
  else menu.focus({ preventScroll: true })

  return close
}

/**
 * 终端右键菜单：复制 / 粘贴 / 查找 / 清屏 / 新建标签。
 */
export function attachContextMenu(
  hostEl: HTMLElement,
  getActiveSession: () => TerminalSession | undefined,
  onNewTab: () => void
) {
  hostEl.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    const session = getActiveSession()
    if (!session) return

    const selection = session.term.getSelection()
    showMenu([
      {
        label: '复制',
        shortcut: shortcutLabel('terminal.copy'),
        disabled: !selection,
        action: () => {
          if (!selection) return
          navigator.clipboard.writeText(selection).catch(() => { /* 剪贴板不可用 */ })
        }
      },
      {
        label: '粘贴',
        shortcut: shortcutLabel('terminal.paste'),
        action: () => { void session.pasteFromClipboard() }
      },
      {
        label: '查找',
        shortcut: shortcutLabel('search.toggle'),
        action: () => bus.emit('search:toggle', { needle: session.term.getSelection() })
      },
      'separator',
      { label: '清屏', shortcut: shortcutLabel('terminal.clear'), action: () => session.term.clear() },
      'separator',
      { label: '新建标签', shortcut: shortcutLabel('tab.new'), action: onNewTab }
    ], e.clientX, e.clientY)
  })
}
