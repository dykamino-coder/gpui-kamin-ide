// Keep IPC frames separate and ordered. During a long replay, dispatch a few
// consecutive batches in one JS turn so the UI paints their combined result.
// Single messages, the first screen and control frames never wait for a timer.
export type HistoryBatch = boolean | ((deliver: () => void) => void)

export function historyDelivery(receive: (frame: unknown) => void, batch?: HistoryBatch) {
  let tab: string | undefined
  let until = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let queued: unknown[] = []

  function flush() {
    if (!queued.length) return
    const frames = queued
    queued = []
    clearTimeout(timer)
    timer = undefined
    const deliver = () => {
      for (const frame of frames) receive(frame)
    }
    if (typeof batch === 'function') batch(deliver)
    else deliver()
  }

  function accept(frame: unknown) {
    const event = frame as { kind?: unknown; channel?: unknown; args?: unknown } | null
    if (event?.kind === 'event' && event.channel === 'jsonl-entries' && Array.isArray(event.args)) {
      const [id, rows] = event.args
      if (typeof id === 'string' && Array.isArray(rows) && rows.length >= 32 && rows.length <= 150) {
        const now = performance.now()
        const burst = tab === id && now < until
        tab = id
        until = now + 240
        if (burst) {
          queued.push(frame)
          if (queued.length === 6) flush()
          else timer ??= setTimeout(flush, 40)
          return
        }
      }
    }
    flush()
    receive(frame)
  }

  function reset() {
    tab = undefined
    until = 0
    flush()
  }
  return { accept: batch ? accept : receive, reset, flush }
}
