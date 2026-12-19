import { TerminalSession } from '../src/terminal/TerminalSession'
import { readSentMessages } from '../src/terminal/SentMessages'
import { MessageNavigator } from '../src/ui/MessageNavigator'
import { shortcuts } from '../src/shortcuts'

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
const settle = async () => { for (let i = 0; i < 5; i++) await frame() }
const assert = (ok: boolean, message: string) => { if (!ok) throw new Error(message) }

export async function runMessageNavigationTests(
  test: (name: string, fn: () => void | Promise<void>) => Promise<void>,
  receiveOutput: (id: string, data: string) => void
) {
  const host = document.getElementById('terminal-host')!
  const session = new TerminalSession()
  await session.start()
  host.append(session.host)
  session.show()
  await settle()
  const navigator = new MessageNavigator(host)
  navigator.setSession(session)
  const detach = shortcuts.attach(window)
  const receive = async (text: string) => {
    receiveOutput(session.ptyId, text)
    await new Promise<void>(resolve => session.term.write('', resolve))
    await settle()
  }
  const transcript = Array.from({ length: 5 }, (_, i) => `› ${i >= 3 ? '重复消息' : `第 ${i + 1} 条 ${'中文长消息 '.repeat(25)}`}\r\n  第二行明细\r\n\r\n${Array.from({ length: 65 }, (_, n) => `response ${i} line ${n}\r\n`).join('')}\r\n`).join('')
  const render = () => receive('\x1b[3J\x1b[2J\x1b[H' + transcript + '› 尚未发送的草稿')
  try {
    await render()
    await test('message index includes native, multiline and repeated prompts but excludes the unsent composer', () => {
      const entries = readSentMessages(session.term)
      assert(entries.length === 5, `expected 5 sent messages, got ${JSON.stringify(entries)}`)
      assert(entries[0].text.includes('第二行明细') && entries[0].text.includes('中文长消息'), 'wrapped or multiline message text was lost')
      assert(entries[3].text === entries[4].text && entries[3].line !== entries[4].line, 'duplicate submissions were merged')
      assert(!entries.some(entry => entry.text.includes('尚未发送')), 'unsent input appeared in the sent message index')
    })
    await test('message list filters by number or content and jumps without sending terminal input', async () => {
      const area = session.term.textarea!
      area.focus()
      const beforeRows = session.term.rows
      navigator.toggle()
      const panel = host.querySelector<HTMLElement>('.message-navigator')!
      const filter = panel.querySelector<HTMLInputElement>('input')!
      assert(!panel.hidden && document.activeElement === filter, 'message list did not focus search')
      assert(session.term.rows === beforeRows, 'opening message index resized the terminal')
      filter.value = '重复消息'
      filter.dispatchEvent(new Event('input'))
      assert(panel.querySelectorAll('[data-message]').length === 2, 'content filtering did not preserve duplicate messages')
      filter.value = '#3'
      filter.dispatchEvent(new Event('input'))
      assert(panel.querySelectorAll('[data-message]').length === 1, 'number filter was not exact')
      filter.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter', bubbles: true, cancelable: true }))
      await settle()
      const target = readSentMessages(session.term)[2]
      assert(panel.hidden && session.term.buffer.active.viewportY === target.line - 2, 'message jump did not show the requested position')
      assert(session.hasFocus(), 'message jump did not restore terminal focus')
      const top = session.term.buffer.active.viewportY
      await receive('streaming after message jump\r\n')
      assert(session.term.buffer.active.viewportY === top, 'new output pulled the selected message back to the bottom')
    })
    await test('message positions are resolved again after clear/replay and font reflow', async () => {
      await render()
      session.setFontSize(17)
      await settle()
      navigator.toggle()
      const panel = host.querySelector<HTMLElement>('.message-navigator')!
      const filter = panel.querySelector<HTMLInputElement>('input')!
      filter.value = '#5'
      filter.dispatchEvent(new Event('input'))
      await render()
      panel.querySelector<HTMLButtonElement>('[data-message="5"]')!.click()
      await settle()
      const target = readSentMessages(session.term)[4]
      assert(session.term.buffer.active.viewportY === target.line - 2, 'jump used a stale pre-replay line number')
      document.getElementById('btn-latest-output')!.click()
      await settle()
      assert(session.term.buffer.active.viewportY === session.term.buffer.active.baseY, 'latest-output action did not resume following output')
    })
    await test('message list has keyboard navigation, empty results and session-local cleanup', async () => {
      navigator.toggle()
      const panel = host.querySelector<HTMLElement>('.message-navigator')!
      const filter = panel.querySelector<HTMLInputElement>('input')!
      filter.value = ''
      filter.dispatchEvent(new Event('input'))
      filter.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', key: 'ArrowDown', bubbles: true, cancelable: true }))
      assert((document.activeElement as HTMLElement).dataset.message === '1', 'keyboard did not enter the message list')
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }))
      assert(panel.hidden && document.activeElement === document.getElementById('btn-messages'), 'Escape lost the trigger focus')
      navigator.toggle()
      filter.value = 'no-such-message'
      filter.dispatchEvent(new Event('input'))
      assert(!!panel.querySelector('.message-empty') && !panel.querySelector('[data-message]'), 'missing search had no empty state')
      navigator.setSession(null)
      assert(panel.hidden && document.querySelector<HTMLButtonElement>('#btn-messages')!.disabled, 'closed session left a live message target')
    })
    await test('message shortcut toggles from its search input and long lists preserve focus during live output', async () => {
      navigator.setSession(session)
      await receive('\x1b[3J\x1b[2J\x1b[H' + Array.from({ length: 120 }, (_, i) => `› message ${i}\r\n\r\nanswer\r\n\r\n`).join('') + '› ')
      navigator.toggle()
      const panel = host.querySelector<HTMLElement>('.message-navigator')!
      const filter = panel.querySelector<HTMLInputElement>('input')!
      filter.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
      assert(panel.hidden, 'toggle shortcut did not close from the message filter')
      navigator.toggle()
      filter.value = ''
      filter.dispatchEvent(new Event('input'))
      const list = panel.querySelector<HTMLElement>('ol')!
      const button = list.querySelector<HTMLButtonElement>('[data-message="120"]')!
      button.focus({ preventScroll: true })
      button.scrollIntoView({ block: 'nearest' })
      const top = list.scrollTop
      await receive('background output while choosing a message\r\n')
      await new Promise(resolve => setTimeout(resolve, 300))
      assert(document.activeElement === button && list.scrollTop === top, 'live output replaced the focused message or reset list scroll')
      const bounds = panel.getBoundingClientRect()
      assert(bounds.top >= 0 && bounds.bottom <= innerHeight && list.scrollHeight > list.clientHeight, 'long list overflowed the application')
      navigator.setSession(null)
      session.term.clear()
      assert(readSentMessages(session.term).every(entry => entry.line < session.term.buffer.normal.length), 'cleared history kept stale line targets')
    })
  } finally {
    detach()
    navigator.dispose()
    session.dispose()
    host.replaceChildren()
  }
}
