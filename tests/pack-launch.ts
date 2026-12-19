import { Terminal } from '@xterm/xterm'
import { launchPack } from '../src/presets/launch'
import { BUILTIN_PACKS } from '../src/presets/builtin'
import type { InjectionPack } from '../src/presets/types'
import type { TerminalController } from '../src/terminal/TerminalController'
import type { TerminalSession } from '../src/terminal/TerminalSession'
import { bus } from '../src/core/EventBus'

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const write = (term: Terminal, text: string) => new Promise<void>((resolve) => term.write(text, resolve))
const assert = (ok: boolean, message: string) => { if (!ok) throw new Error(message) }

export async function runPackTests() {
  const results: { name: string; ok: boolean; error?: string }[] = []
  const test = async (name: string, run: () => Promise<void>) => {
    try { await run(); results.push({ name, ok: true }) }
    catch (error) { results.push({ name, ok: false, error: String(error) }) }
  }
  const originalWrite = window.spark.write
  let counter = 0
  function setup(overrides: Partial<InjectionPack> = {}) {
    const term = new Terminal({ cols: 40, rows: 24, allowProposedApi: true })
    const element = document.createElement('div')
    document.body.appendChild(element)
    term.open(element)
    const writes: string[] = []
    const session = { ptyId: `pack-${++counter}`, term, shellPath: 'powershell.exe', isExited: () => false, focus: () => {}, supportsDraftTransfer: () => false, isDraftInputReady: () => true } as unknown as TerminalSession
    let alive = true
    const controller = {
      create: async () => session.ptyId,
      all: () => alive ? [session] : [],
      active: () => session
    } as unknown as TerminalController
    const data = term.onData((text) => writes.push(text))
    window.spark.write = (id, text) => { assert(id === session.ptyId, 'wrote to the wrong terminal'); writes.push(text) }
    const pack: InjectionPack = {
      id: 'test', name: 'test', launchCommand: 'codex --no-alt-screen',
      inputReadyPattern: '^\\s*›\\s*$', injectText: 'first line\r\n中文 "quoted" $value `literal`', readyTimeoutMs: 2500,
      ...overrides
    }
    const close = () => { alive = false; bus.emit('session:closed', { id: session.ptyId }) }
    return {
      term, writes, session, pack, controller, close,
      dispose: () => { close(); data.dispose(); term.dispose(); element.remove(); window.spark.write = originalWrite }
    }
  }
  await test('pack reuses the selected shell tab and ignores duplicate injection requests', async () => {
    const state = setup({ injectText: undefined })
    let created = 0
    state.controller.create = async () => { created++; return state.session.ptyId }
    try {
      await write(state.term, 'PS C:\\work> ')
      await Promise.all([launchPack(state.controller, '', state.pack), launchPack(state.controller, '', state.pack)])
      assert(created === 0 && state.writes.join('') === state.pack.launchCommand + '\r', 'existing shell was replaced or launched twice')
    } finally { state.dispose() }
  })
  await test('an explicit pack target stays pinned when another terminal is active', async () => {
    const state = setup({ launchCommand: undefined, injectText: 'pinned prompt' })
    const other = { ptyId: 'unrelated', isExited: () => false } as TerminalSession
    state.controller.active = () => other
    state.controller.all = () => [state.session, other]
    state.controller.create = async () => { throw new Error('must not create another session') }
    try {
      await write(state.term, 'PS C:\\work> ')
      const result = await launchPack(state.controller, '', state.pack, '', { targetSessionId: state.session.ptyId })
      assert(result === 'success' && state.writes.join('') === 'pinned prompt\r', 'explicit target wrote into the active peer')
      assert(state.controller.active() === other, 'remote pack changed active session')
    } finally { state.dispose() }
  })
  await test('a missing explicit pack target fails without falling back to the active terminal', async () => {
    const state = setup()
    let error = ''
    try {
      const result = await launchPack(state.controller, '', state.pack, '', { targetSessionId: 'closed-session', onError: (value) => { error = value } })
      assert(result === 'failed' && !!error && state.writes.length === 0, 'missing target fell back to the active terminal')
    } finally { state.dispose() }
  })
  await test('manager direct text cannot append to an existing PowerShell command line', async () => {
    const state = setup({ launchCommand: undefined, injectText: 'NEW_COMMAND', readyTimeoutMs: 120 })
    try {
      await write(state.term, '\x1b[?2004hPS C:\\work> unfinished command')
      const result = await launchPack(state.controller, '', state.pack, '', { targetSessionId: state.session.ptyId, directInput: true, onError: () => {} })
      assert(result === 'failed' && state.writes.length === 0, 'direct text was appended to a partially edited shell command')
    } finally { state.dispose() }
  })
  await test('an established working Codex receives a full pack immediately without idle status or a duplicate launch', async () => {
    const state = setup({ inputTransport: 'codex-editor' })
    const drafts: string[] = []
    state.session.supportsDraftTransfer = () => true
    state.session.isDraftInputReady = () => false
    state.session.replaceInputDraft = async (text) => { drafts.push(text) }
    state.controller.create = async () => { throw new Error('must not create a tab') }
    try {
      await write(state.term, '\x1b[?2004h\x1b]7501;state=working:app=codex\x07› existing UI hint')
      const started = performance.now()
      await launchPack(state.controller, '', state.pack)
      assert(drafts[0] === state.pack.injectText && state.writes.join('') === '\r', 'pack relaunched Codex or missed its existing composer')
      assert(performance.now() - started < 150, 'established Codex retained a fixed readiness or post-transfer delay')
    } finally { state.dispose() }
  })
  await test('a shared text-only pack uses the native Codex draft interface from the terminal menu', async () => {
    const state = setup({ launchCommand: undefined, inputTransport: 'paste', autoSubmit: false })
    const drafts: string[] = []
    state.session.supportsDraftTransfer = () => true
    state.session.replaceInputDraft = async (text) => { drafts.push(text) }
    try {
      await write(state.term, '\x1b[?2004h› ')
      const result = await launchPack(state.controller, '', state.pack)
      assert(result === 'success' && drafts.length === 1 && drafts[0] === state.pack.injectText, 'text-only pack did not use complete draft transfer')
      assert(state.writes.length === 0 && state.pack.inputTransport === 'paste', 'text-only pack submitted unexpectedly or mutated the saved configuration')
    } finally { state.dispose() }
  })
  await test('a cold Codex startup must report stable idle before requesting the external editor', async () => {
    const state = setup({ inputTransport: 'codex-editor' })
    let idle = false
    let available = false
    let transfers = 0
    state.session.supportsDraftTransfer = () => available
    state.session.isDraftInputReady = () => available && idle
    state.session.replaceInputDraft = async () => { transfers++ }
    const running = launchPack(state.controller, '', state.pack)
    try {
      await write(state.term, 'PS C:\\work> ')
      await pause(450)
      available = true
      await write(state.term, '\r\n\x1b[?2004h› Ask Codex to do anything')
      await pause(550)
      assert(transfers === 0 && state.writes.length === 2, 'Ctrl+G was dispatched on the loading screen')
      idle = true
      await write(state.term, '\x1b]7501;state=idle:app=codex\x07')
      await pause(100)
      idle = false
      await write(state.term, '\x1b]7501;state=working:app=codex\x07')
      await pause(550)
      assert(transfers === 0, 'transient startup idle bypassed initialization')
      idle = true
      await write(state.term, '\x1b]7501;state=idle:app=codex\x07')
      assert(await running === 'success' && transfers === 1 && state.writes.at(-1) === '\r', 'stable idle did not transfer and submit exactly once')
    } finally { state.dispose(); await running }
  })
  await test('an empty window creates only one initial terminal even if launch is clicked twice', async () => {
    const state = setup({ launchCommand: undefined, injectText: undefined })
    let created = 0
    let finishCreate: (id: string) => void = () => {}
    state.controller.active = () => undefined
    state.controller.create = () => { created++; return new Promise((resolve) => { finishCreate = resolve }) }
    const first = launchPack(state.controller, '', state.pack)
    try {
      await launchPack(state.controller, '', state.pack)
      assert(created === 1, 'duplicate launch created multiple initial tabs')
      finishCreate(state.session.ptyId)
      await first
    } finally { finishCreate(''); state.dispose(); await first }
  })
  await test('pack waits for shell and app readiness, pastes once, then submits separately', async () => {
    const state = setup()
    const running = launchPack(state.controller, 'powershell.exe', state.pack)
    try {
      await write(state.term, 'Starting profile...\r\n'); await pause(450)
      assert(state.writes.length === 0, 'command was typed before shell prompt')
      await write(state.term, `PS C:\\${'long-path-'.repeat(8)}> `); await pause(450)
      assert(state.writes.join('') === state.pack.launchCommand + '\r', 'launch command was not submitted exactly once')
      await write(state.term, '\r\nLoading Codex...\r\n\x1b[?2004h› 1. Trust this directory'); await pause(450)
      assert(state.writes.length === 2, 'prompt was injected into a confirmation screen')
      await write(state.term, '\r\x1b[2K› ')
      await running
      assert(state.writes.length === 4, 'expected command, Enter, one paste and one Enter')
      const pasted = '\x1b[200~' + state.pack.injectText!.replace(/\r?\n/g, '\r') + '\x1b[201~'
      assert(state.writes[2] === pasted, 'multiline prompt was not sent as one bracketed paste')
      assert(state.writes[3] === '\r', 'prompt remained in input without submission')
    } finally { state.dispose(); await running }
  })
  await test('closing a pack terminal cancels pending injection', async () => {
    const state = setup()
    const running = launchPack(state.controller, 'powershell.exe', state.pack)
    try {
      await write(state.term, 'PS C:\\work> '); await pause(450)
      state.close(); await running
      await write(state.term, '\r\n\x1b[?2004h› '); await pause(450)
      assert(state.writes.length === 2, 'closed terminal received delayed input')
    } finally { state.dispose() }
  })
  await test('continuous title output does not postpone a ready shell or application prompt', async () => {
    const state = setup({ readyTimeoutMs: 900 })
    const running = launchPack(state.controller, '', state.pack)
    const redraw = setInterval(() => { state.term.write('\x1b]0;Codex working\x07') }, 20)
    try {
      await write(state.term, 'PS C:\\work> ')
      await pause(500)
      assert(state.writes.join('') === state.pack.launchCommand + '\r', 'continuous shell output prevented launch submission')
      await write(state.term, '\r\n\x1b[?2004h› ')
      await running
      assert(state.writes.length === 4 && state.writes[3] === '\r', 'continuous application output prevented prompt submission')
    } finally { clearInterval(redraw); state.dispose(); await running }
  })
  await test('paste echoes cannot restart the delay before automatic submission', async () => {
    const state = setup({ launchCommand: undefined, readyTimeoutMs: 700 })
    let redraw: ReturnType<typeof setInterval> | undefined
    const echo = state.term.onData(() => {
      redraw ??= setInterval(() => { state.term.write('\x1b[?25h') }, 20)
    })
    try {
      await write(state.term, '\x1b[?2004hPS C:\\work> ')
      await launchPack(state.controller, '', state.pack)
      assert(state.writes.length === 2 && state.writes[1] === '\r', 'paste redraws postponed Enter until timeout')
      await pause(750)
      assert(state.writes.length === 2, 'a completed injection sent a second Enter')
      const lines = Array.from({ length: state.term.buffer.active.length }, (_, i) => state.term.buffer.active.getLine(i)?.translateToString(true)).join('')
      assert(!lines.includes('超时'), 'completed injection retained its timeout handler')
    } finally { clearInterval(redraw); echo.dispose(); state.dispose() }
  })
  await test('manual Enter during paste completes the stage without a second automatic Enter or timeout', async () => {
    const state = setup({ launchCommand: undefined, readyTimeoutMs: 700 })
    const running = launchPack(state.controller, '', state.pack)
    try {
      await write(state.term, '\x1b[?2004hPS C:\\work> ')
      await pause(190)
      assert(state.writes.length === 1, 'paste did not reach the input')
      state.term.input('\r', true)
      await running
      await pause(750)
      assert(state.writes.length === 2 && state.writes[1] === '\r', 'manual submission received a duplicate Enter')
      const lines = Array.from({ length: state.term.buffer.active.length }, (_, i) => state.term.buffer.active.getLine(i)?.translateToString(true)).join('')
      assert(!lines.includes('超时'), 'manual submission retained its timeout handler')
    } finally { state.dispose(); await running }
  })
  await test('closing during paste prevents the deferred Enter', async () => {
    const state = setup({ launchCommand: undefined })
    const running = launchPack(state.controller, '', state.pack)
    try {
      await write(state.term, '\x1b[?2004hPS C:\\work> '); await pause(190)
      assert(state.writes.length === 1, 'prompt paste did not start')
      state.close(); await running
      assert(state.writes.length === 1, 'Enter was sent after closing the terminal')
    } finally { state.dispose() }
  })
  await test('readiness timeout sends no input and displays an error', async () => {
    const state = setup({ readyTimeoutMs: 80 })
    try {
      await launchPack(state.controller, '', state.pack)
      await pause(30)
      assert(state.writes.length === 0, 'timeout still sent a command')
      const lines = Array.from({ length: state.term.buffer.active.length }, (_, i) => state.term.buffer.active.getLine(i)?.translateToString(true)).join('')
      assert(lines.includes('超时'), 'timeout did not show an error in the terminal')
    } finally { state.dispose() }
  })
  await test('multiline injection is refused if bracketed paste is unavailable', async () => {
    const state = setup({ launchCommand: undefined })
    try {
      await write(state.term, 'PS C:\\work> ')
      await launchPack(state.controller, '', state.pack)
      assert(state.writes.length === 0, 'raw multiline input reached the shell')
    } finally { state.dispose() }
  })
  await test('built-in packs submit automatically', async () => {
    assert(BUILTIN_PACKS.every((pack) => pack.autoSubmit !== false), 'a built-in pack still stops at the input box')
    assert(BUILTIN_PACKS.every((pack) => pack.inputTransport === 'codex-editor'), 'Codex packs still simulate multiline console pastes')
  })
  await test('editing a pasted pack stops automatic Enter without writing errors into terminal output', async () => {
    const state = setup({ launchCommand: undefined })
    let error = ''
    try {
      await write(state.term, '\x1b[?2004hPS C:\\work> ')
      const running = launchPack(state.controller, '', state.pack, '', { onError: (message) => { error = message } })
      await pause(190)
      assert(state.writes.length === 1, 'paste did not start')
      state.term.input('manual edit', true)
      assert(await running === 'failed', 'manual edit did not stop the operation')
      await pause(300)
      assert(state.writes.length === 2 && !state.writes.includes('\r'), 'editing was followed by automatic Enter')
      assert(error.includes('手动输入'), 'interruption was not reported')
      assert(!state.term.buffer.active.getLine(1)?.translateToString(true).includes('内容包'), 'feedback corrupted terminal output')
    } finally { state.dispose() }
  })
  await test('cancel during readiness or paste prevents delayed input and permits retry', async () => {
    const state = setup({ launchCommand: undefined, injectText: 'one line' })
    try {
      const abort = new AbortController()
      const first = launchPack(state.controller, '', state.pack, '', { signal: abort.signal, onError: () => {} })
      abort.abort()
      assert(await first === 'cancelled', 'readiness cancellation failed')
      await write(state.term, 'PS C:\\work> ')
      const secondAbort = new AbortController()
      const second = launchPack(state.controller, '', state.pack, '', { signal: secondAbort.signal, onError: () => {} })
      await pause(190)
      secondAbort.abort()
      assert(await second === 'cancelled', 'paste cancellation failed')
      await pause(280)
      assert(state.writes.join('') === 'one line', 'cancelled paste received Enter')
      state.writes.length = 0
      assert(await launchPack(state.controller, '', state.pack) === 'success', 'cancelled operation prevented retry')
      assert(state.writes.join('') === 'one line\r', 'retry was not submitted exactly once')
    } finally { state.dispose() }
  })
  await test('shell text right of the cursor is not mistaken for an empty prompt', async () => {
    const state = setup({ readyTimeoutMs: 220 })
    let error = ''
    try {
      await write(state.term, 'PS C:\\work> existing-input\x1b[14D')
      const result = await launchPack(state.controller, '', state.pack, '', { onError: (message) => { error = message } })
      assert(result === 'failed' && error.includes('超时') && state.writes.length === 0, 'pack appended to an occupied shell prompt')
    } finally { state.dispose() }
  })
  await test('terminal device replies do not cancel pack readiness', async () => {
    const state = setup({ injectText: undefined })
    try {
      await write(state.term, 'PS C:\\work> ')
      const running = launchPack(state.controller, '', state.pack)
      await write(state.term, '\x1b[6n\x1b[c')
      assert(await running === 'success', 'device reply was treated as manual input')
      assert(state.writes.at(-1) === '\r', 'device query interrupted submission')
    } finally { state.dispose() }
  })
  await test('invalid packs cannot create empty tabs and cancelling creation prevents later injection', async () => {
    const state = setup({ inputReadyPattern: '[' })
    let created = 0
    state.controller.active = () => undefined
    state.controller.create = async () => { created++; return state.session.ptyId }
    try {
      assert(await launchPack(state.controller, '', state.pack) === 'failed' && created === 0, 'invalid configuration created a tab')
      let resolveCreate: (id: string) => void = () => {}
      state.controller.create = () => new Promise((resolve) => { resolveCreate = resolve })
      const abort = new AbortController()
      const running = launchPack(state.controller, '', { ...state.pack, inputReadyPattern: 'ready' }, '', { signal: abort.signal })
      abort.abort()
      resolveCreate(state.session.ptyId)
      assert(await running === 'cancelled' && state.writes.length === 0, 'cancelled creation injected late input')
    } finally { state.dispose() }
  })
  await test('Codex editor packs send one full draft and never press Enter before the application resumes', async () => {
    const text = 'FIRST\n\n' + '中文 😀 "quotes" $literal\r\n'.repeat(2000) + 'LAST'
    const state = setup({ launchCommand: undefined, inputTransport: 'codex-editor', injectText: text })
    let resume: () => void = () => {}
    const drafts: string[] = []
    state.session.supportsDraftTransfer = () => true
    state.session.isDraftInputReady = () => false
    state.session.replaceInputDraft = async (value) => {
      drafts.push(value)
      await new Promise<void>((resolve) => { resume = resolve })
    }
    await write(state.term, '\x1b[?2004h› ')
    const running = launchPack(state.controller, '', state.pack)
    try {
      await pause(20)
      assert(drafts[0] === text && drafts.length === 1, 'long content pack was split or altered')
      assert(state.writes.length === 0, 'Enter was sent before draft transfer completed')
      resume()
      await running
      assert(state.writes.length === 1 && state.writes[0] === '\r', 'native draft was not submitted exactly once')
    } finally { resume(); state.dispose(); await running }
  })
  await test('cancelling an acknowledged native pack prevents Enter even without a settling delay', async () => {
    const state = setup({ inputTransport: 'codex-editor' })
    const abort = new AbortController()
    state.session.supportsDraftTransfer = () => true
    state.session.replaceInputDraft = async () => { abort.abort() }
    try {
      await write(state.term, '\x1b[?2004h› ')
      const result = await launchPack(state.controller, '', state.pack, '', { signal: abort.signal, onError: () => {} })
      assert(result === 'cancelled' && state.writes.length === 0, 'cancelled native draft was submitted')
    } finally { state.dispose() }
  })
  await test('content packs prefer the selected workspace and retain their fallback when none is selected', async () => {
    const state = setup({ launchCommand: undefined, injectText: undefined, cwd: 'C:\\pack-default' })
    const directories: (string | undefined)[] = []
    state.controller.active = () => undefined
    state.controller.create = async (_shell, cwd) => { directories.push(cwd); return state.session.ptyId }
    try {
      await launchPack(state.controller, '', state.pack, "C:\\workspace 中文's folder")
      await launchPack(state.controller, '', state.pack)
      assert(directories[0] === "C:\\workspace 中文's folder" && directories[1] === state.pack.cwd, 'content pack ignored workspace precedence')
      assert(BUILTIN_PACKS.every((pack) => !pack.launchCommand?.includes('--cd')), 'built-in command overrides the selected working directory')
    } finally { state.dispose() }
  })
  return results
}
