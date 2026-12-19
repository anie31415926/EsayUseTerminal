export interface BatchItem<T> { id: string; value: T }
export type BatchState = 'queued' | 'running' | 'success' | 'failed' | 'cancelled' | 'unknown'
export interface BatchOutcome { state: BatchState; message: string }

export async function runBatch<T>(
  items: BatchItem<T>[],
  run: (value: T, id: string) => Promise<{ ok: boolean; message: string; uncertain?: boolean }>,
  signal: AbortSignal,
  update: (id: string, outcome: BatchOutcome) => void,
  concurrency = 4
) {
  const queue = [...items]
  for (const item of queue) update(item.id, { state: 'queued', message: '等待发送' })
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (signal.aborted) { update(item.id, { state: 'cancelled', message: '已取消，未发送' }); continue }
      update(item.id, { state: 'running', message: '正在发送' })
      try {
        const result = await run(item.value, item.id)
        update(item.id, { state: result.ok ? 'success' : result.uncertain ? 'unknown' : signal.aborted ? 'cancelled' : 'failed', message: result.message })
      } catch (error) {
        update(item.id, { state: signal.aborted ? 'cancelled' : 'failed', message: error instanceof Error ? error.message : String(error) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(1, concurrency)) }, worker))
}
