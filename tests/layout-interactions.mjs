import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import console from 'node:console'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** Exercises the real renderer and PTY, with no model request or user profile changes. */
export async function verifyLayoutInteractions(evaluate, until, screenshots) {
  await until(() => evaluate('!!document.querySelector(".tab.active")'))
  const oldId = await evaluate('document.querySelector(".tab.active").dataset.id')
  await evaluate('document.getElementById("btn-new-tab").click(); true')
  await until(() => evaluate(`(() => { const id = document.querySelector('.tab.active')?.dataset.id; return id && id !== ${JSON.stringify(oldId)} })()`))
  const session = await until(() => evaluate('window.spark.listSessions().then(sessions => sessions.find(item => item.id === document.querySelector(".tab.active")?.dataset.id))'))
  await evaluate(`window.layoutOutput = ''; window.offLayoutOutput = window.spark.onData(${JSON.stringify(session.id)}, text => { window.layoutOutput += text }); true`)
  await until(() => evaluate("window.layoutOutput.includes('>')"))
  const command = "1..600 | ForEach-Object { Write-Output ('LAYOUT history ' + $_) }; Write-Output ('LAYOUT_'+'READY')\r"
  await evaluate(`window.spark.write(${JSON.stringify(session.id)}, ${JSON.stringify(command)}); true`)
  await until(() => evaluate("window.layoutOutput.includes('LAYOUT_READY')"))
  await delay(200)
  await verifyViewportChanges(evaluate, until, session.id, screenshots)
  await evaluate('window.offLayoutOutput(); true')
  console.log('PASS source renderer preserves latest output and historical text through workspace, search, input, dialog, tab and window layout changes at 640/1280px')
}

export async function verifyViewportChanges(evaluate, until, sessionId, screenshots = null, settleMs = 150) {
  const snapshot = `(() => {
    const host = document.querySelector('.session-host:not([style*="display: none"])');
    const viewport = host.querySelector('.xterm-viewport');
    const terminal = document.getElementById('terminal-host').getBoundingClientRect();
    const screen = host.querySelector('.xterm-screen').getBoundingClientRect();
    return { top: viewport.scrollTop, maximum: viewport.scrollHeight - viewport.clientHeight,
      first: host.querySelector('.xterm-rows').firstElementChild.textContent,
      active: document.querySelector('.tab.active')?.dataset.id,
      thumb: document.querySelector('.scrollbar-thumb').style.cssText,
      track: document.querySelector('.scrollbar-track').clientHeight,
      hosts: [...document.querySelectorAll('.session-host')].map(el => ({ display: el.style.display, width: el.clientWidth, first: el.querySelector('.xterm-rows')?.firstElementChild?.textContent, maximum: el.querySelector('.xterm-viewport')?.scrollHeight - el.querySelector('.xterm-viewport')?.clientHeight })),
      parents: ['#app', '#terminal-host', '.session-host:not([style*="display: none"])'].map(selector => document.querySelector(selector).scrollTop),
      screen: { bottom: screen.bottom, right: screen.right }, terminal: { bottom: terminal.bottom, right: terminal.right },
      fits: screen.bottom <= terminal.bottom && screen.right <= terminal.right };
  })()`
  const settleViewport = async () => {
    await delay(settleMs)
    if (settleMs < 500) return
    let last = ''
    let stableSince = Date.now()
    await until(async () => {
      const current = JSON.stringify(await evaluate(snapshot))
      if (current !== last) { last = current; stableSince = Date.now() }
      return Date.now() - stableSince >= 500
    })
  }
  const check = async (before, history, action) => {
    await settleViewport()
    const after = await evaluate(snapshot)
    assert.ok(history ? after.first === before.first : after.top >= after.maximum - 2, `${action} moved ${history ? 'history' : 'latest output'}: ${JSON.stringify({ before, after })}`)
    assert.ok(after.fits && after.parents.every(value => value === 0), `${action} clipped the terminal or scrolled a parent: ${JSON.stringify(after)}`)
  }
  await evaluate('document.querySelector(".input-editor:not([hidden]) .input-editor-terminal")?.click(); if (document.getElementById("workspace-bar").hidden) document.getElementById("btn-workspace-toggle").click(); document.querySelector(".findbar-input").value = ""; true')
  await settleViewport()
  for (const history of [false, true]) {
    await settleViewport()
    await evaluate(`(() => {
      const track = document.querySelector('.scrollbar-track');
      const rect = track.getBoundingClientRect();
      track.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, clientY: rect.top + rect.height * ${history ? '0.3' : '1'} }));
      window.dispatchEvent(new MouseEvent('mouseup'));
      return true;
    })()`)
    const immediate = await evaluate(snapshot)
    await delay(Math.max(150, settleMs))
    const before = await evaluate(snapshot)
    assert.ok(history ? before.top > 0 && before.top < before.maximum - 100 : before.top >= before.maximum - 2, `failed to establish ${history ? 'history' : 'bottom'} reading position in ${sessionId}: ${JSON.stringify({ immediate, before })}`)
    for (const action of ['collapse workspace', 'expand workspace']) {
      await evaluate('document.getElementById("btn-workspace-toggle").click(); true')
      await check(before, history, action)
    }
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true })); true`)
    await check(before, history, 'open search')
    await evaluate(`document.querySelector('.findbar-input').dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true })); true`)
    await check(before, history, 'close search')
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); true`)
    await check(before, history, 'show application input')
    await evaluate('document.querySelector(".input-editor:not([hidden]) .input-editor-terminal").click(); true')
    await check(before, history, 'return to native input')
    await evaluate('document.getElementById("btn-shortcuts").click(); true')
    await check(before, history, 'open shortcut dialog')
    await evaluate('document.querySelector(".shortcut-panel-close").click(); true')
    await check(before, history, 'close shortcut dialog')
    await evaluate('document.getElementById("btn-new-tab").click(); true')
    await until(() => evaluate(`(() => { const id = document.querySelector('.tab.active')?.dataset.id; return id && id !== ${JSON.stringify(sessionId)} })()`))
    await evaluate(`document.querySelector('.tab[data-id="${sessionId}"]').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })); true`)
    await check(before, history, 'return from another tab')
    for (const width of [640, 1280]) {
      await evaluate.command('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false })
      await check(before, history, `resize to ${width}`)
      if (screenshots) {
        const shot = await evaluate.command('Page.captureScreenshot', { format: 'png' })
        await writeFile(join(screenshots, `layout-${history ? 'history' : 'bottom'}-${width}.png`), Buffer.from(shot.data, 'base64'))
      }
    }
    await evaluate.command('Emulation.clearDeviceMetricsOverride')
    await settleViewport()
    await check(before, history, 'restore window size')
  }
}
