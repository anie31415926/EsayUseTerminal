import { readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { setInterval, setTimeout } from 'node:timers'

// A local Codex-like composer: keep redrawing while a bracketed paste awaits Enter.
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
process.stdout.write('\x1b[?2004h› Loading composer...')
if (process.env.SPARK_DISPATCH_TICKET) process.stdout.write(`\r\n#${process.env.SPARK_DISPATCH_TICKET} transport fixture\r\n`)
let ready = false
setTimeout(() => process.stdout.write('\x1b]7501;state=idle:app=codex\x07'), 100)
setTimeout(() => process.stdout.write('\x1b]7501;state=working:app=codex\x07'), 200)
setTimeout(() => {
  ready = true
  process.stdout.write('\x1b]7501;state=idle:app=codex\x07\r\x1b[2K› ')
}, 800)
setInterval(() => process.stdout.write('\x1b]0;Pack composer working\x07'), 20)
let received = ''
let submissions = 0
let draft = process.env.SPARK_FIXTURE_DRAFT || ''
let editing = false
process.stdin.on('data', (chunk) => {
  // PTY chunks are a byte stream: Enter and the next Ctrl+G can arrive together.
  for (const key of chunk) {
    if (key === '\x07' && !editing && ready) {
      editing = true
      process.stdout.write('\x1b[?2004l')
      const file = process.env.SPARK_PACK_RESULT + '.txt'
      writeFileSync(file, draft)
      // The file/pipe helper must not share raw-mode console handles across instances.
      const helper = spawn(`${process.env.VISUAL} "${file}"`, { shell: true, stdio: 'ignore', windowsHide: true })
      helper.on('exit', (code) => {
        if (code !== 0) process.exit(code || 1)
        draft = readFileSync(file, 'utf8')
        editing = false
        process.stdout.write('\r\n\x1b[?2004h› ')
      })
      continue
    }
    if (draft && key === '\r' && !editing) {
      writeFileSync(process.env.SPARK_PACK_RESULT, JSON.stringify({ text: draft, submissions: ++submissions }))
      draft = ''
      process.stdout.write('\x1b]7501;state=working:app=codex\x07')
      continue
    }
    received += key
  }
  if (received.includes('\x03')) process.exit(0)
  const end = received.indexOf('\x1b[201~')
  if (end < 0) return
  const remainder = received.slice(end + '\x1b[201~'.length)
  submissions = (remainder.match(/\r/g) ?? []).length
  if (submissions) {
    const start = received.indexOf('\x1b[200~')
    writeFileSync(process.env.SPARK_PACK_RESULT, JSON.stringify({
      text: received.slice(start + '\x1b[200~'.length, end), submissions
    }))
  }
})
