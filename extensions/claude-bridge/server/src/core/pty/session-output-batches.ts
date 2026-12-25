// Console output on its way to the client: joined into frames, and the CLI is
// paused while the client has not drawn what was sent.
import type { WebSocket as WS } from 'ws'
import { OutputFlow } from '../server/terminal-output-flow'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { onSocketWritable } from '../utils/socket-writes'
import { sendToClient } from './session-io'
import { OUTPUT_BATCH_MAX_CHARS, OUTPUT_DEBOUNCE_MS, OUTPUT_MAX_WAIT_MS } from './session-output-patterns'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-io')

export function outputBatches(session: PtySession) {
  let disposed = false
  let held = false
  let outputBuffer = ''
  let trailTimer: ReturnType<typeof setTimeout> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  // The CLI waits while the client has not drawn what was sent to it (the same
  // flow as the admin console). One count per connection: a new client starts
  // from zero, and a CLI paused for the old one runs again.
  const pty = session.pty
  let flow: OutputFlow | null = null
  let flowWs: WS | null = null
  function endFlow() {
    const paused = flow?.isPaused
    flow?.dispose()
    flow = null
    flowWs = null
    if (!paused) return
    try {
      pty.resume()
    } catch {
      /* exited */
    }
  }
  function flowFor(ws: WS): OutputFlow {
    if (flow && flowWs === ws) return flow
    endFlow()
    flowWs = ws
    flow = new OutputFlow({
      buffered: () => (ws.bufferedAmount ?? 0) + (held ? outputBuffer.length : 0),
      onWritable: (listener) => onSocketWritable(ws, listener),
      pause: () => pty.pause(),
      resume: () => {
        if (!disposed) pty.resume()
      },
    })
    return flow
  }

  function flush() {
    if (trailTimer) clearTimeout(trailTimer)
    if (maxTimer) clearTimeout(maxTimer)
    trailTimer = maxTimer = null
    if (held) return
    const batch = outputBuffer
    outputBuffer = ''
    if (batch && !session.detachedAt && !disposed) {
      const current = flowFor(session.ws)
      // `total` names the end of this frame in the connection's count; the
      // client reports the end of what it has drawn (session:drawn).
      if (sendToClient(session.ws, { type: 'session:output', data: batch, total: current.sentTotal + batch.length }))
        current.noteSent(batch.length)
    }
  }

  function reset() {
    outputBuffer = ''
    flush()
    endFlow()
  }

  function append(data: string) {
    // Held output cannot make room by being sent: it is cut into frames after.
    const limit = held ? Infinity : OUTPUT_BATCH_MAX_CHARS
    for (let offset = 0; offset < data.length;) {
      if (outputBuffer.length >= limit) flush()
      let end = Math.min(data.length, offset + limit - outputBuffer.length)
      // Keep a surrogate pair together when splitting a large chunk.
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1]!)) end--
      if (end === offset) {
        flush()
        continue
      }
      outputBuffer += data.slice(offset, end)
      offset = end
    }
    if (held) flowFor(session.ws).settle()
  }

  function add(data: string) {
    append(data)
    if (trailTimer) clearTimeout(trailTimer)
    trailTimer = setTimeout(flush, OUTPUT_DEBOUNCE_MS)
    if (!maxTimer) {
      maxTimer = setTimeout(flush, OUTPUT_MAX_WAIT_MS)
    }
  }

  return {
    add,
    reset,
    hold(on: boolean) {
      held = on
      if (on) return
      const kept = outputBuffer
      outputBuffer = ''
      append(kept)
      flush()
      flow?.settle()
    },
    unsent: () => outputBuffer.length,
    taken(total: unknown) {
      if (!disposed && flowWs === session.ws) flow?.noteTaken(total)
    },
    end() {
      disposed = true
      reset()
    },
  }
}
