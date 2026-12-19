import { TerminalSession } from '../src/terminal/TerminalSession'
import { OperationFeedback } from '../src/ui/OperationFeedback'
import { WorkspaceToolbar } from '../src/ui/WorkspaceToolbar'
import { WorkspaceBar } from '../src/ui/WorkspaceBar'
import { FindBox } from '../src/ui/FindBox'
import { prepareLayoutChange } from '../src/core/LayoutChanges'
import { bus } from '../src/core/EventBus'
import { ScrollBar } from '../src/ui/ScrollBar'

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
const settle = async () => { for (let i = 0; i < 5; i++) await frame() }
const assert = (ok: boolean, message: string) => { if (!ok) throw new Error(message) }
const write = (session: TerminalSession, text: string) => new Promise<void>((resolve) => session.term.write(text, resolve))

export async function runLayoutTests(
  test: (name: string, fn: () => void | Promise<void>) => Promise<void>,
  receiveOutput: (id: string, data: string) => void
) {
  const host = document.getElementById('terminal-host')!
  const session = new TerminalSession()
  await session.start()
  host.append(session.host)
  session.show()
  await settle()
  const originalFont = session.getFontSize()
  const originalZoom = session.getZoom()
  session.setZoom(1)
  session.setFontSize(13)
  await settle()
  try {
    await test('terminal text uses DOM rows instead of per-tab WebGL glyph textures', async () => {
      const sample = '中文渲染检查 Mixed ASCII 0123456789'
      await write(session, `\x1b[31m${sample}\x1b[0m\r\n`)
      await settle()
      assert(!!session.host.querySelector('.xterm-rows'), 'terminal did not use the DOM text renderer')
      assert(!session.host.querySelector('canvas'), 'terminal still allocates GPU text surfaces')
      assert(session.host.querySelector('.xterm-rows')!.textContent!.includes(sample), 'DOM renderer lost multilingual output')
      const peers: TerminalSession[] = []
      try {
        for (let i = 0; i < 18; i++) {
          const peer = new TerminalSession()
          peers.push(peer)
          await peer.start()
          host.append(peer.host)
        }
        assert(!host.querySelector('canvas'), 'background tabs still allocate GPU text surfaces')
        assert(session.host.querySelector('.xterm-rows')!.textContent!.includes(sample), 'opening many tabs damaged the original text')
      } finally { peers.forEach((peer) => peer.dispose()) }
    })
    await test('Windows terminals retain scrollback when ConPTY grows and repaints its viewport', async () => {
      assert(session.term.options.windowsPty?.backend === 'conpty', 'PTY compatibility metadata was not applied')
      session.term.resize(80, 12)
      await write(session, Array.from({ length: 40 }, (_, i) => `conpty ${i}\r\n`).join(''))
      const base = session.term.buffer.active.baseY
      session.term.resize(80, 20)
      assert(session.term.buffer.active.baseY === base, 'growing rows pulled history into the ConPTY repaint area')
      await write(session, '\x1b[H\x1b[2Jnew viewport')
      assert(session.term.buffer.active.getLine(base - 1)!.translateToString(true).startsWith('conpty'), 'ConPTY repaint replaced historical output')
      session.term.reset()
      session.setFontSize(13)
      await settle()
    })
    await write(session, Array.from({ length: 350 }, (_, i) => `history ${i}\r\n`).join(''))
    await settle()
    const position = () => {
      const buffer = session.term.buffer.active
      return { bottom: buffer.viewportY === buffer.baseY, line: buffer.getLine(buffer.viewportY)!.translateToString(true) }
    }
    const assertPosition = (before: ReturnType<typeof position>, action: string) => {
      const after = position()
      assert(before.bottom ? after.bottom : after.line === before.line, `${action} lost reading position: ${JSON.stringify({ before, after })}`)
      const viewport = session.host.querySelector<HTMLElement>('.xterm-viewport')!
      // xterm scrolls in device-cell heights; its DOM canvas height is rounded separately.
      const rowHeight = Math.round(session.host.querySelector('.xterm-screen')!.getBoundingClientRect().height / session.term.rows * devicePixelRatio) / devicePixelRatio
      const expectedTop = Math.min(viewport.scrollHeight - viewport.clientHeight, session.term.buffer.active.viewportY * rowHeight)
      assert(Math.abs(viewport.scrollTop - expectedTop) < 2, `${action} left the rendered viewport out of sync: ${JSON.stringify({ top: viewport.scrollTop, expectedTop, rowHeight, maximum: viewport.scrollHeight - viewport.clientHeight, line: session.term.buffer.active.viewportY })}`)
      for (const element of [session.host, host, document.getElementById('app')!, document.body, document.documentElement]) {
        assert(element.scrollTop === 0, `${action} scrolled a parent container`)
      }
      assert(session.term.rows === session.fit.proposeDimensions()?.rows, `${action} left stale terminal rows`)
    }
    const seedPosition = async (history: boolean) => {
      bus.emit('viewport:scroll-intent', { host: session.host })
      if (history) session.term.scrollToLine(100)
      else session.term.scrollToBottom()
      await settle()
      return position()
    }
    await test('operation progress, long errors, completion and dismissal preserve latest output and history', async () => {
      const feedback = new OperationFeedback()
      host.before(feedback.element)
      try {
        for (const history of [false, true]) {
          const before = await seedPosition(history)
          feedback.start('Preparing pack', () => {})
          session.term.scrollToTop()
          await settle()
          assertPosition(before, 'progress start')
          feedback.update('long progress '.repeat(45))
          await settle()
          assertPosition(before, 'progress wrap')
          feedback.finish('Completed')
          await settle()
          assertPosition(before, 'completion')
          feedback.element.querySelector('button')!.click()
          await settle()
          assertPosition(before, 'dismissal')
          feedback.finish('error '.repeat(55), true)
          await settle()
          assertPosition(before, 'error display')
          feedback.dismiss()
          await settle()
          assertPosition(before, 'error dismissal')
        }
      } finally { feedback.dispose(); await settle() }
    })
    await test('success feedback dismisses automatically, errors stay visible and old timers cannot close a new task', async () => {
      const feedback = new OperationFeedback()
      host.before(feedback.element)
      try {
        const before = await seedPosition(true)
        feedback.finish('Completed', false, 15)
        await new Promise((resolve) => setTimeout(resolve, 35))
        await settle()
        assert(feedback.element.hidden, 'success message never dismissed')
        assertPosition(before, 'automatic completion dismissal')
        feedback.finish('old success', false, 15)
        feedback.start('new task', () => {})
        await new Promise((resolve) => setTimeout(resolve, 35))
        assert(!feedback.element.hidden, 'old timer dismissed a running task')
        feedback.finish('failure', true, 15)
        await new Promise((resolve) => setTimeout(resolve, 35))
        assert(!feedback.element.hidden, 'failure disappeared before inspection')
      } finally { feedback.dispose(); await settle() }
    })
    await test('workspace disclosure preserves both reading modes, fields and focus without leaving a blank row', async () => {
      const toolbar = new WorkspaceToolbar()
      const bar = document.getElementById('workspace-bar')!
      const toggle = document.getElementById('btn-workspace-toggle')!
      const input = bar.querySelector('input')!
      const original = input.value
      try {
        input.value = 'C:\\unchanged-workspace'
        for (const history of [false, true]) {
          const before = await seedPosition(history)
          input.focus({ preventScroll: true })
          toolbar.setCollapsed(true)
          await settle()
          assert(bar.getBoundingClientRect().height === 0 && toggle.getAttribute('aria-expanded') === 'false', 'collapsed toolbar left a row or incorrect disclosure state')
          assert(document.activeElement === toggle, 'hidden input kept keyboard focus')
          assertPosition(before, 'collapse workspace')
          toggle.click()
          await settle()
          assert(!bar.hidden && input.value === 'C:\\unchanged-workspace', 'expanding lost the configured path')
          assertPosition(before, 'expand workspace')
        }
      } finally { input.value = original; toolbar.setCollapsed(false); toolbar.dispose(); await settle() }
    })
    await test('layout snapshots survive a delayed native scroll after fit, but explicit wheel and scrollbar intent win', async () => {
      const before = await seedPosition(true)
      prepareLayoutChange()
      requestAnimationFrame(() => { session.term.scrollToTop() })
      await settle()
      assertPosition(before, 'delayed native scroll')
      prepareLayoutChange()
      session.host.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }))
      session.term.scrollToLine(80)
      await settle()
      assert(session.term.buffer.active.viewportY === 80, 'layout restoration overrode user wheel input')
      prepareLayoutChange()
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToLine(60)
      await settle()
      assert(session.term.buffer.active.viewportY === 60, 'layout restoration overrode user scrollbar input')
    })
    await test('workspace errors, input errors and screenshot attachment rows preserve the current reading position', async () => {
      const workspace = new WorkspaceBar(async (value) => value)
      try {
        for (const history of [false, true]) {
          session.enableInputEditor()
          await settle()
          const before = await seedPosition(history)
          workspace.showError('workspace error '.repeat(40))
          await settle()
          assertPosition(before, 'workspace error')
          document.querySelector('#workspace-bar input')!.dispatchEvent(new Event('input'))
          await settle()
          assertPosition(before, 'workspace error clear')
          const draft = document.querySelector<HTMLTextAreaElement>('.input-editor:not([hidden]) textarea')!
          await write(session, '\x1b[?2004l')
          draft.value = 'first\nsecond'
          draft.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true }))
          await settle()
          assertPosition(before, 'draft error')
          draft.value = ''
          draft.dispatchEvent(new Event('input'))
          await settle()
          assertPosition(before, 'draft error clear')
          const images = window.spark.images
          const descriptor = Object.getOwnPropertyDescriptor(window.spark, 'images')
          try {
            Object.assign(window.spark, { images: { ...images, paste: async () => ({ id: 'layout-image', path: 'C:\\image.png', width: 1, height: 1, preview: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' }), release: async () => {} } })
            await session.pasteFromClipboard()
            await settle()
            assertPosition(before, 'screenshot row')
            document.querySelector<HTMLButtonElement>('.input-image-remove')!.click()
            await settle()
            assertPosition(before, 'screenshot removal')
          } finally {
            if (descriptor) Object.defineProperty(window.spark, 'images', descriptor)
            else Reflect.deleteProperty(window.spark, 'images')
          }
        }
      } finally { workspace.dispose(); document.getElementById('workspace-error')!.hidden = true; await settle() }
    })
    await test('workspace disclosure eligibility excludes unsaved paths, errors and in-flight directory changes', async () => {
      let finish: (value: string) => void = () => {}
      const workspace = new WorkspaceBar(() => new Promise((resolve) => { finish = resolve }), 'C:\\applied')
      const input = document.querySelector<HTMLInputElement>('#workspace-bar input')!
      try {
        assert(workspace.canCollapse, 'accepted workspace cannot collapse')
        input.value = 'C:\\unsaved'
        assert(!workspace.canCollapse, 'unsaved directory can be hidden by pack completion')
        document.querySelector<HTMLButtonElement>('[data-act="go"]')!.click()
        assert(!workspace.canCollapse, 'in-flight workspace can collapse')
        finish('C:\\resolved')
        await settle()
        assert(workspace.canCollapse && input.value === 'C:\\resolved', 'resolved workspace never became eligible')
        workspace.showError('failed')
        assert(!workspace.canCollapse, 'workspace error can be hidden by pack completion')
        input.dispatchEvent(new Event('input'))
        assert(workspace.canCollapse, 'cleared error still blocks disclosure')
      } finally { workspace.dispose(); input.value = ''; document.getElementById('workspace-error')!.hidden = true; await settle() }
    })
    await test('search open and close preserve position while an explicit match is allowed to scroll', async () => {
      const find = new FindBox()
      find.setSession(session)
      try {
        for (const history of [false, true]) {
          document.querySelector<HTMLInputElement>('.findbar-input')!.value = ''
          const before = await seedPosition(history)
          find.toggle()
          await settle()
          assertPosition(before, 'search open')
          const input = document.querySelector<HTMLInputElement>('.findbar-input')!
          input.value = 'history 40'
          input.dispatchEvent(new Event('input'))
          await settle()
          assert(session.term.buffer.active.viewportY < session.term.buffer.active.baseY, 'layout forced the search result back to latest output')
          const match = position()
          find.toggle()
          await settle()
          assertPosition(match, 'search close')
        }
      } finally { find.dispose(); await settle() }
    })
    await test('returning to the window repaints text without resetting history or the latest output', async () => {
      const refresh = session.term.refresh
      let repaints = 0
      session.term.refresh = (start, end) => { repaints++; refresh.call(session.term, start, end) }
      try {
        for (const history of [true, false]) {
          bus.emit('viewport:scroll-intent', { host: session.host })
          if (history) session.term.scrollToLine(120)
          else session.term.scrollToBottom()
          await settle()
          const buffer = session.term.buffer.active
          const position = buffer.viewportY
          const count = repaints
          window.dispatchEvent(new Event('focus'))
          document.dispatchEvent(new Event('visibilitychange'))
          await settle()
          assert(repaints > count, 'window return did not refresh the text')
          assert(buffer.viewportY === position, 'window return changed the scroll position')
        }
      } finally { session.term.refresh = refresh }
    })
    await test('window blur captures the reading position before a native focus scroll', async () => {
      for (const history of [false, true]) {
        const before = await seedPosition(history)
        window.dispatchEvent(new Event('blur'))
        session.term.scrollToTop()
        window.dispatchEvent(new Event('focus'))
        await settle()
        assertPosition(before, 'window focus')
      }
    })
    await test('hidden tabs retain their own history checkpoint through peer layout changes and new output', async () => {
      const toolbar = new WorkspaceToolbar()
      const peer = new TerminalSession()
      try {
        await peer.start()
        host.append(peer.host)
        for (const history of [false, true]) {
          const before = await seedPosition(history)
          session.hide()
          peer.show()
          toolbar.setCollapsed(true)
          await write(session, 'background output\r\n')
          session.term.scrollToTop()
          await settle()
          peer.hide()
          session.show()
          session.focus()
          await settle()
          assertPosition(before, 'reactivating hidden tab')
          toolbar.setCollapsed(false)
          await settle()
        }
      } finally { peer.dispose(); session.show(); toolbar.setCollapsed(false); toolbar.dispose(); await settle() }
    })
    await test('font changes preserve history position without jumping to either end', async () => {
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToLine(120)
      await settle()
      const first = session.term.buffer.active.getLine(session.term.buffer.active.viewportY)!.translateToString(true)
      for (const size of [18, 25, 11, 16, 13]) {
        session.setFontSize(size)
        await settle()
        const buffer = session.term.buffer.active
        assert(buffer.getLine(buffer.viewportY)!.translateToString(true) === first, `font ${size} moved history to ${buffer.viewportY}: ${buffer.getLine(buffer.viewportY)!.translateToString(true)}`)
      }
    })
    await test('hidden sessions never resize their PTY to an invisible viewport', async () => {
      const rows = session.term.rows
      const cols = session.term.cols
      session.hide()
      session.setFontSize(20)
      await settle()
      assert(session.term.rows === rows && session.term.cols === cols, `hidden terminal resized to ${session.term.cols}x${session.term.rows}`)
      session.show()
      await settle()
    })
    session.show()
    session.setFontSize(13)
    await settle()
    await test('resizing the draft reserves space for every terminal row and keeps the status bar visible', async () => {
      session.enableInputEditor()
      await settle()
      const editor = document.querySelector<HTMLTextAreaElement>('.input-editor:not([hidden]) textarea')!
      for (const height of [140, 220, 76]) {
        editor.style.height = `${height}px`
        await settle()
        const screen = session.host.querySelector<HTMLElement>('.xterm-screen')!.getBoundingClientRect()
        const draft = editor.closest('.input-editor')!.getBoundingClientRect()
        const status = document.getElementById('statusbar')!.getBoundingClientRect()
        assert(screen.bottom <= draft.top, `terminal bottom ${screen.bottom} overlaps draft top ${draft.top}`)
        assert(status.bottom <= innerHeight, 'status bar was pushed below the window')
        assert(session.term.rows === session.fit.proposeDimensions()?.rows, 'terminal rows did not follow the resized draft')
      }
    })
    await test('switching from the draft to terminal input keeps the latest output visible', async () => {
      for (let i = 0; i < 3; i++) {
        session.enableInputEditor()
        await settle()
        bus.emit('viewport:scroll-intent', { host: session.host })
        session.term.scrollToBottom()
        await settle()
        const button = document.querySelector<HTMLButtonElement>('.input-editor:not([hidden]) .input-editor-terminal')!
        button.focus()
        button.click()
        await settle()
        const buffer = session.term.buffer.active
        assert(buffer.viewportY === buffer.baseY, `input switch moved latest output to ${buffer.viewportY}/${buffer.baseY}`)
        assert(session.hasFocus(), 'input switch did not focus the terminal')
      }
    })
    await test('input mode switches preserve the historical line being read and retain the draft', async () => {
      session.enableInputEditor()
      await settle()
      const draft = document.querySelector<HTMLTextAreaElement>('.input-editor:not([hidden]) textarea')!
      draft.value = 'unsent draft'
      for (let i = 0; i < 3; i++) {
        bus.emit('viewport:scroll-intent', { host: session.host })
        session.term.scrollToLine(100)
        await settle()
        const buffer = session.term.buffer.active
        const first = buffer.getLine(buffer.viewportY)!.translateToString(true)
        session.toggleInputEditor()
        await settle()
        assert(buffer.getLine(buffer.viewportY)!.translateToString(true) === first, `hiding draft moved history to ${buffer.viewportY}`)
        session.toggleInputEditor()
        await settle()
        assert(buffer.getLine(buffer.viewportY)!.translateToString(true) === first, `showing draft moved history to ${buffer.viewportY}`)
        assert(draft.value === 'unsent draft' && document.activeElement === draft, 'mode switch lost the draft or input focus')
      }
    })
    await test('reactivating a tab restores the last native or local input focus instead of stealing Codex navigation', async () => {
      session.enableInputEditor()
      const editor = document.querySelector<HTMLTextAreaElement>('.input-editor:not([hidden]) textarea')!
      for (const target of [session.term.textarea!, editor]) {
        target.focus({ preventScroll: true })
        assert(document.activeElement === target, `could not focus ${target === editor ? 'local' : 'native'} input before hiding`)
        session.hide()
        document.getElementById('btn-new-tab')!.focus({ preventScroll: true })
        session.show()
        session.focus()
        await settle()
        assert(document.activeElement === target, `reactivation changed ${target === editor ? 'local' : 'native'} focus to ${document.activeElement?.outerHTML.slice(0, 160)}`)
        assert(!editor.closest<HTMLElement>('.input-editor')!.hidden, 'focusing native input hid the optional editor')
      }
    })
    await test('input mode switches restore history after a native focus scroll during the layout change', async () => {
      session.enableInputEditor()
      await settle()
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToLine(100)
      await settle()
      const buffer = session.term.buffer.active
      const first = buffer.getLine(buffer.viewportY)!.translateToString(true)
      let focusScroll = false
      const focus = session.term.focus
      session.term.focus = () => { focus.call(session.term); focusScroll = true; session.term.scrollToTop() }
      try {
        document.querySelector<HTMLButtonElement>('.input-editor:not([hidden]) .input-editor-terminal')!.click()
        await settle()
        assert(focusScroll, 'focus scroll scenario was not exercised')
        assert(buffer.getLine(buffer.viewportY)!.translateToString(true) === first, `focus scroll was captured as the new history position ${buffer.viewportY}`)
      } finally {
        session.term.focus = focus
        session.enableInputEditor()
        await settle()
      }
    })
    await test('switching input at the bottom restores follow-output even if focus resets the viewport', async () => {
      session.enableInputEditor()
      await settle()
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToBottom()
      await settle()
      const focus = session.term.focus
      session.term.focus = () => { focus.call(session.term); session.term.scrollToTop() }
      try {
        session.toggleInputEditor()
        await settle()
        const buffer = session.term.buffer.active
        assert(buffer.baseY > 0 && buffer.viewportY === buffer.baseY, `switching input lost bottom position: ${buffer.viewportY}/${buffer.baseY}`)
        await write(session, 'latest output after input switch\r\n')
        await settle()
        assert(buffer.viewportY === buffer.baseY, 'input switch stopped following new output')
      } finally {
        session.term.focus = focus
        session.enableInputEditor()
        await settle()
      }
    })
    await test('sending from the application input restores the latest output position', async () => {
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToBottom()
      session.enableInputEditor()
      await settle()
      const draft = document.querySelector<HTMLTextAreaElement>('.input-editor:not([hidden]) textarea')!
      draft.value = 'submitted prompt'
      draft.dispatchEvent(new Event('input', { bubbles: true }))
      draft.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 300))
      await write(session, Array.from({ length: 80 }, (_, i) => `submitted output ${i}\r\n`).join(''))
      await settle()
      const buffer = session.term.buffer.active
      assert(buffer.viewportY === buffer.baseY, `application submit left latest output at ${buffer.viewportY}/${buffer.baseY}`)
    })
    await test('resizing the viewport preserves a historical line while the terminal is not following output', async () => {
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToLine(100)
      await settle()
      const first = session.term.buffer.active.getLine(session.term.buffer.active.viewportY)!.translateToString(true)
      for (const height of [280, 400, 320]) {
        host.style.flex = 'none'
        host.style.height = `${height}px`
        await settle()
        const buffer = session.term.buffer.active
        assert(buffer.getLine(buffer.viewportY)!.translateToString(true) === first, 'resizing moved the history being read')
        assert(session.term.rows === session.fit.proposeDimensions()?.rows, 'terminal rows are stale after resize')
      }
    })
    host.style.flex = ''
    host.style.height = ''
    await settle()
    await test('rapid font changes fit once per frame and keep the latest prompt visible', async () => {
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToBottom()
      await settle()
      let resizes = 0
      const listener = session.term.onResize(() => resizes++)
      try {
        for (const size of [14, 17, 22, 24, 18]) session.setFontSize(size)
        await settle()
        assert(resizes === 1, `slider triggered ${resizes} terminal resizes in one frame`)
        assert(session.term.buffer.active.viewportY === session.term.buffer.active.baseY, 'latest output is no longer visible')
        const screen = session.host.querySelector<HTMLElement>('.xterm-screen')!.getBoundingClientRect()
        assert(screen.bottom <= session.host.getBoundingClientRect().bottom, 'final font size clips the bottom rows')
      } finally { listener.dispose() }
    })
    await test('alternate-screen applications resize without restoring an old normal-buffer position', async () => {
      await write(session, '\x1b[?1049h')
      session.setFontSize(15)
      await settle()
      assert(session.term.buffer.active.type === 'alternate' && session.term.buffer.active.viewportY === 0, 'layout scrolled the alternate screen')
      await write(session, '\x1b[?1049l')
      await settle()
    })
    await test('wrapped history follows its original line when the viewport width changes', async () => {
      await write(session, Array.from({ length: 80 }, (_, i) => `wrapped ${i} ${'detail '.repeat(35)}\r\n`).join(''))
      let line = session.term.buffer.active.baseY - 80
      while (line > 0 && session.term.buffer.active.getLine(line)?.isWrapped) line--
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToLine(line)
      await settle()
      const first = session.term.buffer.active.getLine(session.term.buffer.active.viewportY)!.translateToString(true).slice(0, 20)
      try {
        for (const inset of [180, 40, 16]) {
          session.host.style.right = `${inset}px`
          await settle()
          const buffer = session.term.buffer.active
          assert(buffer.getLine(buffer.viewportY)!.translateToString(true).startsWith(first), `width reflow lost ${first}: ${buffer.getLine(buffer.viewportY)!.translateToString(true)}`)
          assert(session.term.cols === session.fit.proposeDimensions()?.cols, 'terminal columns are stale')
        }
      } finally { session.host.style.right = '' }
    })
    await test('delayed TUI clear-and-replay after a resize restores latest output and relocates historical text', async () => {
      const transcript = Array.from({ length: 350 }, (_, i) => `replay ${i}\r\n`).join('')
      const previous = host.style.height
      try {
        for (const history of [false, true]) {
          bus.emit('viewport:scroll-intent', { host: session.host })
          await write(session, '\x1b[3J\x1b[2J\x1b[H' + transcript)
          await settle()
          bus.emit('viewport:scroll-intent', { host: session.host })
          if (history) session.term.scrollToLine(100)
          else session.term.scrollToBottom()
          await settle()
          const before = position()
          prepareLayoutChange()
          host.style.flex = 'none'
          host.style.height = history ? '330px' : '360px'
          await settle()
          await new Promise((resolve) => setTimeout(resolve, 180))
          await write(session, '\x1b[3J\x1b[2J\x1b[H' + transcript.slice(0, 1000))
          await new Promise((resolve) => setTimeout(resolve, 70))
          await write(session, transcript.slice(1000))
          session.term.scrollToTop()
          await new Promise((resolve) => setTimeout(resolve, 260))
          await settle()
          assertPosition(before, 'delayed TUI transcript replay')
        }
      } finally { host.style.flex = ''; host.style.height = previous; await settle() }
    })
    await test('a hidden tab keeps its checkpoint after the resize-redraw timer expires', async () => {
      const before = await seedPosition(true)
      prepareLayoutChange()
      host.style.flex = 'none'
      host.style.height = '350px'
      await settle()
      session.hide()
      await new Promise((resolve) => setTimeout(resolve, 1600))
      session.term.scrollToTop()
      session.show()
      await settle()
      assertPosition(before, 'hidden redraw checkpoint')
      host.style.flex = ''; host.style.height = ''
      await settle()
    })
    const receive = async (data: string) => {
      receiveOutput(session.ptyId, data)
      await write(session, '')
      await settle()
    }
    await test('dragging history during continuous PTY output never restores an earlier drag position', async () => {
      const bar = new ScrollBar(host)
      bar.bind(session)
      try {
        await seedPosition(false)
        const thumb = host.querySelector<HTMLElement>('.scrollbar-thumb')!
        const track = host.querySelector<HTMLElement>('.scrollbar-track')!
        const start = thumb.getBoundingClientRect().top + 4
        thumb.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientY: start, bubbles: true }))
        const span = track.clientHeight - thumb.clientHeight
        for (const distance of [0.15, 0.3, 0.5]) {
          window.dispatchEvent(new MouseEvent('mousemove', { clientY: start - span * distance }))
          const requested = session.term.buffer.active.viewportY
          await receive('working output\r\n')
          assert(session.term.buffer.active.viewportY === requested, `stream snapped drag from ${requested} to ${session.term.buffer.active.viewportY}`)
        }
      } finally { window.dispatchEvent(new MouseEvent('mouseup')); bar.unbind(); host.querySelector('.scrollbar-track')!.remove() }
    })
    await test('normal-buffer wheel scrolling stays local even while the TUI enables mouse reporting', async () => {
      await seedPosition(false)
      await receive('\x1b[?1000h\x1b[?1006h')
      const before = session.term.buffer.active.viewportY
      session.host.querySelector('.xterm-screen')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }))
      const requested = session.term.buffer.active.viewportY
      assert(requested < before, 'TUI intercepted the history wheel instead of scrolling')
      await receive('working wheel output\r\n')
      assert(session.term.buffer.active.viewportY === requested, 'streaming output reset the wheel position')
      await receive('\x1b[?1000l\x1b[?1006l')
    })
    await test('ordinary PTY clear-and-replay preserves bottom and history without a layout change', async () => {
      const transcript = Array.from({ length: 350 }, (_, i) => `stream replay ${i}\r\n`).join('')
      for (const history of [false, true]) {
        bus.emit('viewport:scroll-intent', { host: session.host })
        await receive('\x1b[3J\x1b[2J\x1b[H' + transcript)
        bus.emit('viewport:scroll-intent', { host: session.host })
        if (history) session.term.scrollToLine(100)
        else session.term.scrollToBottom()
        const before = position()
        await receive('\x1b[3J\x1b[2J\x1b[H' + transcript.slice(0, 600))
        await new Promise(resolve => setTimeout(resolve, 70))
        await receive(transcript.slice(600))
        await new Promise(resolve => setTimeout(resolve, 260))
        await settle()
        assertPosition(before, 'ordinary PTY replay')
      }
    })
    await test('native navigation cancels a stale history checkpoint before its resulting redraw', async () => {
      bus.emit('viewport:scroll-intent', { host: session.host })
      session.term.scrollToLine(100)
      await receive('background stream\r\n')
      const area = session.term.textarea!
      area.focus({ preventScroll: true })
      area.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, bubbles: true, cancelable: true }))
      assert(session.term.buffer.active.viewportY === session.term.buffer.active.baseY, 'native navigation did not return to the live TUI')
      await receive('\x1b[H\x1b[Jnative picker\r\n')
      await new Promise(resolve => setTimeout(resolve, 260))
      await settle()
      assert(session.term.buffer.active.viewportY === session.term.buffer.active.baseY, 'old history restoration hid the native picker')
    })
    await test('closing a terminal during asynchronous clipboard text loading cancels the late paste', async () => {
      const clipboard = navigator.clipboard
      const descriptor = Object.getOwnPropertyDescriptor(clipboard, 'readText')
      const late = new TerminalSession()
      let finishRead: (text: string) => void = () => {}
      let pastes = 0
      try {
        await late.start()
        Object.defineProperty(clipboard, 'readText', { configurable: true, value: () => new Promise<string>((resolve) => { finishRead = resolve }) })
        late.term.paste = () => { pastes++ }
        const pending = late.pasteFromClipboard()
        await Promise.resolve()
        await Promise.resolve()
        late.dispose()
        late.dispose()
        finishRead('do not paste into a disposed terminal')
        await pending
        assert(pastes === 0, 'late clipboard result reached a disposed terminal')
      } finally {
        late.dispose()
        if (descriptor) Object.defineProperty(clipboard, 'readText', descriptor)
        else Reflect.deleteProperty(clipboard, 'readText')
      }
    })
  } finally {
    session.setFontSize(originalFont)
    session.setZoom(originalZoom)
    session.dispose()
    host.style.flex = ''
    host.style.height = ''
    host.replaceChildren()
  }
}
