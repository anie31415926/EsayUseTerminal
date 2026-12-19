import { createConnection } from 'node:net'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'

// Stdin carries only the task binding, never the P4Lab token or pipe credential.
try {
  const root = process.env.SPARK_USER_DATA || join(process.env.APPDATA, 'spark-terminal')
  const manifest = JSON.parse(readFileSync(join(root, 'review-monitor/bridge.json'), 'utf8'))
  if (manifest.version !== 1 || typeof manifest.token !== 'string' || !/^\\\\\.\\pipe\\spark-review-[a-f0-9]+$/.test(manifest.endpoint)) throw new Error('Invalid bridge')
  const command = JSON.parse(readFileSync(0, 'utf8'))
  if (!['register', 'status', 'dispatch-arm', 'dispatch-pause', 'dispatch-retry-blocked', 'targets', 'listen-start', 'listen-stop'].includes(command.type)) throw new Error('Invalid command')
  const result = await new Promise((resolve, reject) => {
    const socket = createConnection(manifest.endpoint); let buffer = ''; let bytes = 0
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('Unknown outcome')) }, 110000)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(JSON.stringify({ ...command, token: manifest.token }) + '\n'))
    socket.on('error', reject)
    socket.on('close', () => { clearTimeout(timer); if (!buffer.includes('\n')) reject(new Error('Incomplete response')) })
    socket.on('data', (chunk) => {
      buffer += chunk; bytes += Buffer.byteLength(chunk)
      if (bytes > 8000000) { socket.destroy(); reject(new Error('Oversize response')); return }
      if (buffer.includes('\n')) { try { resolve(JSON.parse(buffer.slice(0, buffer.indexOf('\n')))) } catch (error) { reject(error) } socket.destroy() }
    })
  })
  process.stdout.write(JSON.stringify(result) + '\n')
  if (!result.ok) process.exitCode = 2
} catch {
  process.stdout.write(JSON.stringify({ ok: false, error: 'Spark automation unavailable or outcome unknown. Query status; never repeat review submission.' }) + '\n')
  process.exitCode = 2
}
