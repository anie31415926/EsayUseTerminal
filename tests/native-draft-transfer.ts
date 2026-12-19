import { Terminal } from '@xterm/xterm'
import { NativeDraftTransfer } from '../src/terminal/NativeDraftTransfer'
import { TerminalInputTarget } from '../src/terminal/TerminalInputTarget'

type Test = (name: string, run: () => void | Promise<void>) => Promise<void>
const assert = (ok: boolean, message: string) => { if (!ok) throw new Error(message) }
const write = (term: Terminal, text: string) => new Promise<void>((resolve) => term.write(text, resolve))

export async function runDraftTransferTests(test: Test) {
  await test('old title redraws cannot release a saved draft before the actual editor handoff resumes', async () => {
    const term = new Terminal({ allowProposedApi: true })
    const transfer = new NativeDraftTransfer(term, async () => {})
    try {
      await write(term, '\x1b[?2004h')
      let done = false
      const running = transfer.replace('whole message', 500).then(() => { done = true })
      transfer.handleOpen({ id: 'handoff', text: '' })
      await write(term, '\x1b]0;old title\x07')
      transfer.handleClose('handoff')
      await Promise.resolve()
      assert(!done, 'stale frame completed the transfer before editor restoration')
      await write(term, '\x1b[?2004l\x1b[?2004h› ')
      await running
      assert(done, 'same-batch mode handoff did not complete the saved draft')
    } finally { transfer.dispose(); term.dispose() }
  })
  await test('draft cancellation and manual edits reject safely while protocol replies and late acknowledgements cannot affect a retry', async () => {
    const term = new Terminal({ allowProposedApi: true })
    let saved: () => void = () => {}
    const transfer = new NativeDraftTransfer(term, () => new Promise<void>((resolve) => { saved = resolve }))
    try {
      const abort = new AbortController()
      const first = transfer.replace('first', 500, abort.signal).then(() => '', (error: Error) => error.message)
      transfer.handleOpen({ id: 'first', text: '' })
      abort.abort()
      assert((await first).includes('取消'), 'abort did not stop transfer')
      const acknowledgeFirst = saved
      let done = false
      const second = transfer.replace('second', 500).then(() => { done = true; return '' }, (error: Error) => error.message)
      transfer.handleOpen({ id: 'second', text: '' })
      acknowledgeFirst()
      transfer.handleClose('first')
      await write(term, '\x1b[6n\x1b[c')
      await Promise.resolve()
      assert(!done, 'old acknowledgement completed a new operation')
      term.input('user edit', true)
      assert((await second).includes('手动输入'), 'manual edits did not prevent automatic completion')
      saved()
      transfer.handleClose('second')
      assert(!transfer.handleOpen({ id: 'late', text: '' }), 'cancelled prompt was applied to a late request')
      const preAborted = new AbortController()
      preAborted.abort()
      assert((await transfer.replace('never', 500, preAborted.signal).then(() => '', (error: Error) => error.message)).includes('取消'), 'already cancelled transfer started')
    } finally { transfer.dispose(); term.dispose() }
  })
  await test('draft transfer completes when editor close and Codex redraw arrive before the save IPC reply', async () => {
    const term = new Terminal({ allowProposedApi: true })
    let acknowledge: () => void = () => {}
    const transfer = new NativeDraftTransfer(term, () => new Promise<void>((resolve) => { acknowledge = resolve }))
    try {
      const pending = transfer.replace('full draft', 500)
      let done = false
      const running = pending.then(() => { done = true })
      await write(term, '\x1b[?2004l')
      transfer.handleOpen({ id: 'reordered', text: '' })
      transfer.handleClose('reordered')
      await write(term, '\x1b[?2004h› ')
      assert(!done, 'transfer skipped save acknowledgement')
      acknowledge()
      await running
      assert(done, 'late save acknowledgement failed to finish an already resumed draft')
    } finally { transfer.dispose(); term.dispose() }
  })
  await test('Codex editor and attachment capabilities survive an external editor round trip but not process exit', async () => {
    const term = new Terminal({ allowProposedApi: true })
    const target = new TerminalInputTarget(term)
    try {
      await write(term, '\x1b]7502;editor=spark\x07\x1b]7501;state=idle:app=codex\x07\x1b[?2004h')
      assert(target.supportsDraftEditor() && target.supportsImages(), 'Codex capabilities were not detected')
      await write(term, '\x1b[?2004l')
      assert(!target.supportsImages() && !target.supportsDraftEditor(), 'editor mode accepted input before Codex resumed')
      await write(term, '\x1b[?2004h› ')
      assert(target.supportsDraftEditor() && target.supportsImages(), 'returning from external editing lost the session-owned capability')
      await write(term, '\x1b]7502;editor=\x07\x1b[?2004l\r\nPS C:\\work> ')
      assert(!target.supportsDraftEditor() && !target.supportsImages(), 'exiting Codex left image injection enabled in the shell')
    } finally { target.dispose(); term.dispose() }
  })
  await test('Codex bracketed paste and editor capability do not mean startup is ready for Ctrl+G', async () => {
    const term = new Terminal({ allowProposedApi: true })
    const target = new TerminalInputTarget(term)
    try {
      await write(term, '\x1b]7502;editor=spark\x07\x1b[?2004h› Ask Codex to do anything')
      assert(target.supportsDraftEditor() && !target.isDraftReady(), 'loading screen was treated as ready')
      await write(term, '\x1b]7501;state=idle:app=codex\x07')
      assert(target.isDraftReady(), 'idle composer was not detected')
      await write(term, '\x1b]7501;state=working:app=codex\x07')
      assert(!target.isDraftReady(), 'working startup accepted automatic editor input')
      await write(term, '\x1b]7501;state=idle:app=codex\x07\x1b[?2004l')
      assert(!target.isDraftReady(), 'external editor mode accepted input')
      await write(term, '\x1b[?2004h')
      assert(target.isDraftReady(), 'editor roundtrip lost idle state')
      await write(term, '\x1b]7502;editor=\x07')
      assert(!target.isDraftReady(), 'process exit retained readiness')
    } finally { target.dispose(); term.dispose() }
  })
  await test('native draft transfer retains long Unicode text and waits for save, helper exit and application redraw', async () => {
    const term = new Terminal({ allowProposedApi: true })
    const received: (string | null)[] = []
    let saved: () => void = () => {}
    const transfer = new NativeDraftTransfer(term, async (_id, text) => {
      received.push(text)
      await new Promise<void>((resolve) => { saved = resolve })
    })
    try {
      await write(term, '\x1b[?2004h')
      const text = 'START\n\n' + '中文 😀 "quotes" $value\r\n'.repeat(5000) + 'END'
      let done = false
      const running = transfer.replace(text).then(() => { done = true })
      await write(term, '\x1b[?2004l')
      assert(transfer.handleOpen({ id: 'long', text: '' }), 'draft request was not intercepted')
      await write(term, '\x1b]0;redrawing\x07')
      assert(!done && received[0] === text, 'draft was truncated or completed before save')
      saved()
      await Promise.resolve()
      await write(term, '\x1b]0;still editing\x07')
      assert(!done, 'save alone was treated as application readiness')
      transfer.handleClose('foreign')
      transfer.handleClose('long')
      assert(!done, 'helper close skipped the application redraw barrier')
      await write(term, '\x1b[?2004h\r\n› ')
      await running
      assert(done && received.length === 1, 'transfer did not complete exactly once')
    } finally { transfer.dispose(); term.dispose() }
  })
  await test('native draft transfer protects existing input and rejects unsupported or abandoned transfers', async () => {
    const term = new Terminal({ allowProposedApi: true })
    const received: (string | null)[] = []
    const transfer = new NativeDraftTransfer(term, async (_id, text) => { received.push(text) })
    try {
      const collision = transfer.replace('replacement').then(() => '', (error: Error) => error.message)
      transfer.handleOpen({ id: 'busy', text: 'unsent original' })
      assert((await collision).includes('已有内容') && received[0] === null, 'existing input was overwritten')
      const timeout = transfer.replace('never received', 15).then(() => '', (error: Error) => error.message)
      assert((await timeout).includes('超时'), 'missing editor interface did not time out safely')
      const pending = transfer.replace('closed').then(() => '', (error: Error) => error.message)
      transfer.dispose()
      assert((await pending).includes('关闭'), 'closing a transfer did not reject it')
      assert(!transfer.handleOpen({ id: 'late', text: '' }), 'late editor request received an abandoned prompt')
    } finally { transfer.dispose(); term.dispose() }
  })
}
