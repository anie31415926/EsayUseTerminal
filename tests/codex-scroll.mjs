import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import console from 'node:console'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** A real CLI with a loopback-only model; five sequential messages and live output. */
export async function verifyCodexScrolling(evaluate, until, cwd, codexHome) {
  await codexHome.assertIsolated()
  const pending = new Set()
  let hold = false
  let sequence = 0
  const finish = (response, id) => {
    pending.delete(response)
    if (response.destroyed) return
    const text = Array.from({ length: 150 }, (_, i) => `Response ${id} history line ${i}`).join('\n')
    const item = { id: `msg_${id}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
    response.write(`event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item })}\n\n`)
    response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_${id}`, object: 'response', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}\n\n`)
  }
  const server = createServer(async (request, response) => {
    if (!request.url.endsWith('/responses')) { response.writeHead(404).end(); return }
    for await (const chunk of request) assert.ok(chunk.length)
    const id = ++sequence
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    response.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: `resp_${id}`, status: 'in_progress', output: [] } })}\n\n`)
    pending.add(response)
    response.on('close', () => pending.delete(response))
    if (!hold) finish(response, id)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const session = await until(async () => (await evaluate('window.spark?.listSessions()'))?.[0])
  try {
    await codexHome.useLoopbackServer(server.address().port)
    await evaluate(`window.scrollOutput = ''; window.offScrollOutput = window.spark.onData(${JSON.stringify(session.id)}, text => { window.scrollOutput += text }); window.spark.write(${JSON.stringify(session.id)}, '\\r'); true`)
    await until(() => evaluate("window.scrollOutput.includes('>')"))
    const command = await codexHome.command(`codex --no-daemon --dangerously-bypass-approvals-and-sandbox --cd '${cwd.replaceAll("'", "''")}'`) + '\r'
    await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)}); true`)
    await until(() => evaluate("window.scrollOutput.includes('state=idle') && window.scrollOutput.includes('›')"))
    await delay(400)
    await evaluate("document.querySelector('.session-host:not([style*=\"display: none\"]) textarea').dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); true")
    for (let i = 1; i <= 5; i++) {
      hold = i === 5
      const text = `SPARK_MESSAGE_${i} 中文消息导航检查`
      await evaluate(`window.scrollOutput = ''; document.querySelector('.input-editor:not([hidden]) textarea').value = ${JSON.stringify(text)}; document.querySelector('.input-editor:not([hidden]) .input-editor-send').click(); true`)
      await until(() => evaluate('document.querySelector(".input-editor:not([hidden]) textarea").value === ""'))
      await until(() => sequence >= i)
      await until(() => evaluate(hold ? "window.scrollOutput.includes('state=working')" : "window.scrollOutput.includes('state=idle') || window.scrollOutput.includes('state=done')"))
      await delay(200)
    }
    await until(() => pending.size > 0)
    await evaluate('document.querySelector(".input-editor:not([hidden]) .input-editor-terminal").click(); true')
    await delay(300)
    const snapshot = `(() => {
      const host = document.querySelector('.session-host:not([style*="display: none"])');
      const viewport = host.querySelector('.xterm-viewport');
      return { top: viewport.scrollTop, max: viewport.scrollHeight - viewport.clientHeight, first: host.querySelector('.xterm-rows').firstElementChild.textContent };
    })()`
    const pointer = await evaluate(`(() => { const r = document.querySelector('.scrollbar-thumb').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    await evaluate.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...pointer, button: 'left', clickCount: 1 })
    for (const distance of [65, 140, 230]) {
      await evaluate.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pointer.x, y: pointer.y - distance, button: 'left', buttons: 1 })
      const before = await evaluate(snapshot)
      await delay(150)
      const after = await evaluate(snapshot)
      assert.ok(after.top < after.max - 50 && Math.abs(before.top - after.top) < 2, `working Codex reset drag: ${JSON.stringify({ before, after })}`)
    }
    await evaluate.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pointer.x, y: pointer.y - 230, button: 'left', clickCount: 1 })
    await evaluate('document.getElementById("btn-latest-output").click(); true')
    await delay(250)
    const wheelPoint = await evaluate(`(() => { const r = document.querySelector('.session-host:not([style*="display: none"]) .xterm-screen').getBoundingClientRect(); return { x: r.left + 100, y: r.top + 80 } })()`)
    await evaluate.command('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheelPoint, deltaX: 0, deltaY: -480 })
    await delay(150)
    const before = await evaluate(snapshot)
    await delay(350)
    const after = await evaluate(snapshot)
    assert.ok(before.top < before.max - 100 && Math.abs(before.top - after.top) < 2, `working Codex intercepted wheel: ${JSON.stringify({ before, after })}`)
    assert.ok(pending.size, 'CLI task ended before scrolling was verified')
    console.log('PASS real Codex working task accepts continuous scrollbar dragging and wheel history without snapping back')

    await evaluate('document.getElementById("btn-messages").click(); true')
    const entries = await evaluate("[...document.querySelectorAll('.message-list button')].map(button => ({ number: button.dataset.message, text: button.textContent }))")
    assert.equal(entries.length, 5, `expected 5 native submitted messages: ${JSON.stringify(entries)}`)
    for (let i = 1; i <= 5; i++) assert.ok(entries[i - 1].text.includes(`SPARK_MESSAGE_${i}`), `missing real message ${i}`)
    for (const width of [640, 1280]) {
      await evaluate.command('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false })
      await delay(300)
      const bounds = await evaluate(`(() => { const p = document.querySelector('.message-navigator').getBoundingClientRect(); const list = document.querySelector('.message-list'); return { left: p.left, right: p.right, top: p.top, bottom: p.bottom, width: innerWidth, height: innerHeight, content: list.scrollWidth, available: list.clientWidth } })()`)
      assert.ok(bounds.left >= 0 && bounds.right <= bounds.width && bounds.top >= 0 && bounds.bottom <= bounds.height && bounds.content <= bounds.available, `navigator overflow at ${width}: ${JSON.stringify(bounds)}`)
      const screenshot = await evaluate.command('Page.captureScreenshot', { format: 'png' })
      await writeFile(resolve(`dist/message-navigation-${width}.png`), Buffer.from(screenshot.data, 'base64'))
    }
    await evaluate.command('Emulation.clearDeviceMetricsOverride')
    for (const number of [1, 3, 5]) {
      if (number !== 1) await evaluate('document.getElementById("btn-messages").click(); true')
      await evaluate(`document.querySelector('.message-navigator input').value = '#${number}'; document.querySelector('.message-navigator input').dispatchEvent(new Event('input')); document.querySelector('.message-list button').click(); true`)
      await delay(250)
      assert.ok(await evaluate(`document.querySelector('.session-host:not([style*="display: none"]) .xterm-rows').textContent.includes('SPARK_MESSAGE_${number}')`), `jump missed real message ${number}`)
    }
    console.log('PASS real Codex indexes five native user messages and jumps to messages 1/3/5 while working; layout fits 640/1280px')
    await codexHome.verifySession('SPARK_MESSAGE_1 中文消息导航检查')
    await codexHome.assertUserConfigUnchanged()
  } catch (error) {
    console.error((await evaluate('window.scrollOutput')).slice(-5000))
    throw error
  } finally {
    for (const response of pending) response.destroy()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await evaluate(`window.spark.kill(${JSON.stringify(session.id)}); window.offScrollOutput(); document.getElementById('btn-new-tab').click(); true`)
    await delay(500)
  }
}
