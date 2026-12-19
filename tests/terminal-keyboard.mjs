import assert from 'node:assert/strict'
import console from 'node:console'
import process from 'node:process'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyViewportChanges } from './layout-interactions.mjs'

/** Real Chromium key events through xterm and ConPTY; model transport stays on loopback. */
export async function verifyTerminalKeyboard(evaluate, until, codexHome) {
  const responses = new Set()
  const server = createServer(async (request, response) => {
    for await (const chunk of request) { void chunk }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_keys","status":"in_progress","output":[]}}\n\n')
    responses.add(response)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  await codexHome.useLoopbackServer(server.address().port)
  const session = await until(async () => (await evaluate('window.spark.listSessions()'))?.[0])
  const id = JSON.stringify(session.id)
  await evaluate(`window.keyOutput = ''; window.offKeyOutput = window.spark.onData(${id}, text => { window.keyOutput += text }); true`)
  await until(() => evaluate("window.keyOutput.includes('>')"))
  let background
  let endpoint = ''
  if (process.argv.includes('--chat-list')) {
    const reservation = createServer()
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const port = reservation.address().port
    await new Promise(resolve => reservation.close(resolve))
    endpoint = `ws://127.0.0.1:${port}`
    background = await evaluate(`window.spark.spawn({ cwd: ${JSON.stringify(process.cwd())} })`)
    await evaluate(`window.serverOutput = ''; window.offServerOutput = window.spark.onData(${JSON.stringify(background.id)}, text => { window.serverOutput += text }); true`)
    await until(() => evaluate("window.serverOutput.includes('>')"))
    const serve = await codexHome.command(`codex app-server --listen ${endpoint}`) + '\r'
    await evaluate(`window.spark.write(${JSON.stringify(background.id)}, ${JSON.stringify(serve)}); true`)
    try {
      await until(async () => { try { await globalThis.fetch(`http://127.0.0.1:${port}`); return true } catch { return false } })
    } catch (error) { console.error(await evaluate('window.serverOutput')); throw error }
  }
  const command = await codexHome.command(`codex ${endpoint ? `--remote ${endpoint}` : ''} --dangerously-bypass-approvals-and-sandbox --cd '${process.cwd().replaceAll("'", "''")}'`) + '\r'
  await evaluate(`window.spark.write(${id}, ${JSON.stringify(command)}); true`)
  try { await until(() => evaluate("window.keyOutput.includes('state=idle') && window.keyOutput.includes('›')")) }
  catch (error) { console.error(JSON.stringify(await evaluate('window.keyOutput'))); throw error }
  await delay(500)
  const focus = () => evaluate("document.querySelector('.session-host:not([style*=\"display: none\"]) textarea').focus({ preventScroll: true }); true")
  const key = async (name, code, modifiers = 0) => {
    await evaluate.command('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers })
    await evaluate.command('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers })
  }
  const draft = async (replacement = '') => {
    await evaluate(`window.spark.write(${id}, '\\x07'); true`)
    await until(() => evaluate('!!document.querySelector(".native-draft-editor[open]")'))
    const actual = await evaluate('document.querySelector(".native-draft-editor[open] textarea").value')
    await evaluate(`document.querySelector('.native-draft-editor[open] textarea').value = ${JSON.stringify(replacement)}; document.querySelector('.native-draft-editor[open] footer button:last-child').click(); true`)
    await until(() => evaluate('!document.querySelector(".native-draft-editor[open]")'))
    await delay(250)
    await focus()
    return actual
  }
  try {
    if (endpoint) {
      await focus()
      await delay(700)
      const screen = "document.querySelector('.session-host:not([style*=\"display: none\"]) .xterm-rows').textContent"
      await key('ArrowLeft', 37)
      await until(async () => (await evaluate(screen)).includes('Agent command center'))
      await key('ArrowRight', 39)
      await until(async () => { const text = await evaluate(screen); return !text.includes('Agent command center') && text.includes('Ask Codex to do anything') })
      console.log('PASS real Codex Left opens ChatList and Right returns to the native composer')
    }
    await draft('abc')
    await key('ArrowLeft', 37)
    await evaluate.command('Input.insertText', { text: 'X' })
    await delay(250)
    assert.equal(await draft('first\nsecond'), 'abXc', 'plain Left did not move the native Codex caret once')
    console.log('PASS real Codex receives plain Left through Chromium, xterm and ConPTY')
    await key('ArrowUp', 38)
    await evaluate.command('Input.insertText', { text: 'X' })
    await delay(250)
    assert.equal(await draft(), 'firstX\nsecond', 'Up did not move within the multiline native draft')
    console.log('PASS real Codex Up navigates multiline draft text')
    await evaluate.command('Input.insertText', { text: 'SPARK_KEYBOARD_KICKOFF' })
    await delay(350)
    await key('Enter', 13)
    await until(() => responses.size > 0)
    await evaluate.command('Input.insertText', { text: 'SPARK_QUEUED_MESSAGE' })
    await delay(350)
    await key('Tab', 9)
    await delay(300)
    await key('ArrowLeft', 37, 8)
    await delay(300)
    assert.equal(await draft(), 'SPARK_QUEUED_MESSAGE', 'Shift+Left did not invoke Codex native queued-message editing')
    console.log('PASS real Codex Shift+Left invokes native queued-message editing')
    const text = Array.from({ length: 200 }, (_, i) => `Keyboard transcript ${i}: viewport verification.`).join('\n')
    const message = { id: 'msg_keys', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
    for (const response of responses) {
      response.write(`event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: message })}\n\n`)
      response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_keys', object: 'response', status: 'completed', output: [message], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}\n\n`)
    }
    await until(() => evaluate("window.keyOutput.includes('Keyboard transcript 199')"))
    await delay(700)
    await verifyViewportChanges(evaluate, until, session.id, null, 1000)
    console.log('PASS real Codex transcript keeps latest output and history through native input and window layout changes')
  } catch (error) {
    console.error(JSON.stringify((await evaluate('window.keyOutput')).slice(-4000)))
    throw error
  } finally {
    for (const response of responses) response.destroy()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await evaluate(`window.offKeyOutput(); window.spark.kill(${id}); document.getElementById('btn-new-tab').click(); true`)
    if (background) await evaluate(`window.offServerOutput(); window.spark.kill(${JSON.stringify(background.id)}); true`)
  }
}
