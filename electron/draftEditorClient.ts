import { createConnection } from 'node:net'
import { readFile, writeFile } from 'node:fs/promises'

export const MAX_DRAFT_BYTES = 2 * 1024 * 1024

/** Node-only client: no Electron readiness, Chromium profile or GUI process. */
export async function runDraftEditorHelper(timeoutMs = 600000) {
  const pipe = process.env.SPARK_DRAFT_PIPE
  const file = process.argv.at(-1)
  if (!pipe?.startsWith('\\\\.\\pipe\\spark-draft-') || !file || file === '--spark-edit') throw new Error('Missing draft editor context')
  const seed = await readFile(file, 'utf8')
  if (Buffer.byteLength(seed) > MAX_DRAFT_BYTES / 2) throw new Error('Draft is too large')
  const socket = createConnection(pipe)
  const timer = setTimeout(() => socket.destroy(new Error('Draft editor timed out; original draft was not submitted')), timeoutMs)
  try {
    const text = await new Promise<string | null>((resolve, reject) => {
      let buffer = ''
      let received = false
      socket.setEncoding('utf8')
      socket.on('connect', () => socket.write(JSON.stringify({ text: seed }) + '\n'))
      socket.on('data', (data: string) => {
        buffer += data
        if (Buffer.byteLength(buffer) > MAX_DRAFT_BYTES) { socket.destroy(new Error('Draft is too large')); return }
        if (!buffer.includes('\n') || received) return
        try {
          const response = JSON.parse(buffer.slice(0, buffer.indexOf('\n')))
          if (response.text !== null && typeof response.text !== 'string') throw new Error('Invalid edited draft')
          if (response.text !== null && Buffer.byteLength(response.text) > MAX_DRAFT_BYTES / 2) throw new Error('Draft is too large')
          received = true
          resolve(response.text)
        } catch (error) { reject(error); socket.destroy() }
      })
      socket.on('error', reject)
      socket.on('close', () => { if (!received) reject(new Error('Draft editor closed')) })
    })
    if (text !== null) await writeFile(file, text, 'utf8')
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.end(JSON.stringify({ saved: true }) + '\n', resolve)
    })
  } finally {
    clearTimeout(timer)
    socket.destroy()
  }
}
