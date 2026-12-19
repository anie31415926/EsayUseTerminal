import assert from 'node:assert/strict'
import console from 'node:console'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyViewportChanges } from './layout-interactions.mjs'

/** Exercise the shipped composer against a real CLI, but never contact a model service. */
export async function verifyRealCodexSend(evaluate, until, packText, cwd, codexHome) {
  await codexHome.assertIsolated()
  const requests = []
  const pending = new Set()
  let hold = true
  const finish = (response) => {
    pending.delete(response)
    if (response.destroyed) return
    const text = 'Local transport test complete.\n' + Array.from({ length: 200 }, (_, i) => `Local transcript line ${i}: layout verification.`).join('\n')
    const message = { id: 'msg_local', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
    response.write(`event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: message })}\n\n`)
    response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_local', object: 'response', status: 'completed', output: [message], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}\n\n`)
  }
  const server = createServer(async (request, response) => {
    if (!request.url.endsWith('/responses')) { response.writeHead(404).end(); return }
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push(JSON.parse(body))
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    response.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_local","status":"in_progress","output":[]}}\n\n')
    pending.add(response)
    response.on('close', () => pending.delete(response))
    if (!hold) finish(response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const session = await until(async () => (await evaluate('window.spark?.listSessions()'))?.[0])
  try {
    await evaluate(`window.sendOutput = ''; window.offSendOutput = window.spark.onData(${JSON.stringify(session.id)}, text => { window.sendOutput += text }); true`)
    await until(() => evaluate("window.sendOutput.includes('>')"))
    await codexHome.useLoopbackServer(server.address().port)
    const quote = (value) => `'${value.replaceAll("'", "''")}'`
    const command = await codexHome.command(`codex --dangerously-bypass-approvals-and-sandbox --cd ${quote(cwd)}`) + '\r'
    await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)})`)
    await until(() => evaluate("window.sendOutput.includes('›') && window.sendOutput.includes('state=idle')"))
    await delay(1000)
    await evaluate(`document.querySelector('.session-host:not([style*="display: none"]) textarea').dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); true`)
    const send = async (text) => {
      const start = Date.now()
      await evaluate(`(() => { const editor = document.querySelector('.input-editor:not([hidden]) textarea'); editor.value = ${JSON.stringify(text)}; document.querySelector('.input-editor:not([hidden]) .input-editor-send').click(); return true })()`)
      await until(() => evaluate('document.querySelector(".input-editor:not([hidden]) textarea").value === ""'))
      return Date.now() - start
    }
    await send('SPARK_LOCAL_KICKOFF')
    await until(() => requests.length > 0)
    await until(() => evaluate("window.sendOutput.includes('state=working')"))
    const text = 'SPARK_MANUAL_START\n能看https://example.com/a1?mode=table&query=中文&viewId=3878\n' + '中文 😀 "quotes" $value `literal`\r\n'.repeat(2000) + 'SPARK_MANUAL_END'
    const manualMs = await send(text)
    assert.ok(pending.size, 'local backend stopped working before the manual send')
    const packStart = Date.now()
    await evaluate("document.getElementById('pack-select').value = 'codex-a1-full-access'; document.getElementById('pack-launch').click(); true")
    await until(() => evaluate("!document.getElementById('pack-launch').disabled"))
    const packMs = Date.now() - packStart
    assert.ok(await evaluate("document.querySelector('.operation-feedback span').textContent.endsWith('已完成')"), 'working Codex rejected the pack')
    hold = false
    for (const response of [...pending]) finish(response)
    const userTexts = () => requests.flatMap((request) => request.input ?? []).filter((item) => item.role === 'user')
      .map((item) => (item.content ?? []).filter((part) => part.type === 'input_text').map((part) => part.text).join(''))
    await until(() => userTexts().some((value) => value.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n')))
    await until(() => userTexts().includes(packText))
    const isolatedSession = await codexHome.verifySession('SPARK_LOCAL_KICKOFF')
    await codexHome.assertUserConfigUnchanged()
    console.log(`PASS real Codex session ${isolatedSession.id} exists only in the isolated test home; normal config unchanged`)
    // Auxiliary CLI requests can quote the conversation (for example, title
    // generation). The rollout is authoritative for actual user-message boundaries.
    assert.deepEqual(isolatedSession.messages.slice(isolatedSession.messages.indexOf('SPARK_LOCAL_KICKOFF')).map((value) => value.replace(/\r\n/g, '\n')),
      ['SPARK_LOCAL_KICKOFF', text, packText].map((value) => value.replace(/\r\n/g, '\n')), 'manual text or pack split into multiple submissions')
    console.log(`PASS real Codex 0.166 receives a full long manual message (${manualMs}ms) and full pack (${packMs}ms) while working; loopback model only`)
    await until(() => evaluate("Math.max(window.sendOutput.lastIndexOf('state=idle'), window.sendOutput.lastIndexOf('state=done')) > window.sendOutput.lastIndexOf('state=working')"))
    await delay(500)
    await verifyViewportChanges(evaluate, until, session.id, null, 1000)
    console.log('PASS real Codex long transcript preserves bottom/history through workspace, search, input, help, tab and window size changes; loopback model only')
  } catch (error) {
    console.error((await evaluate('window.sendOutput')).slice(-6000))
    throw error
  } finally {
    for (const response of pending) response.destroy()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await evaluate(`window.spark.kill(${JSON.stringify(session.id)}); window.offSendOutput(); document.getElementById('btn-new-tab').click(); true`)
    await delay(1000)
  }
}
