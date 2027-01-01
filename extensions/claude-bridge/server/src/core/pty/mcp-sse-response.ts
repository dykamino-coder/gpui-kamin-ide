// The answer to a request whose work takes time, as a server-sent event stream.
import { warnLog } from '../logging'
import { periodic, type Periodic } from '../utils/periodic-timers'
import type { mcpProgress } from './mcp-progress'
import { jsonRpcError } from './mcp-request'
import { deliveredByteStream, type DeliveryFrame } from './mcp-tool-notify'
import { errorText } from '@kamin/bridge-contracts/error-text'

// 25s < CLI's 60s fetch timeout, and well under any commonly seen corp
// proxy idle-drop window. Spec-allowed `:`-comment lines are ignored by
// SDK SSE parser but force a chunk on the wire.
const HEARTBEAT_MS = 25_000

export interface SseAnswer {
  sessionId: string
  /** The JSON-RPC id an error of the work is answered with. */
  id: string | number | null | undefined
  headers: Record<string, string>
  /** For a tool call that opted in: sent when its executor has reported new work. */
  progress: ReturnType<typeof mcpProgress> | undefined
  /** The CLI closed the stream before the answer. */
  onDisconnect(): void
  delivered?: () => Promise<void>
}

/** Flush headers before the CLI fetch timeout, keep the stream alive while
 *  `work` runs, and end with its result. */
export function sseResponse(
  answer: SseAnswer,
  work: (onProgress?: (step: number) => void) => Promise<unknown>,
): Response {
  const encoder = new TextEncoder()
  const message = (payload: unknown) => encoder.encode(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
  // Hoisted so cancel() (client disconnect) can stop the keepalive too.
  let closed = false
  let heartbeat: Periodic | null = null
  const stop = (): void => {
    closed = true
    heartbeat?.clear()
    heartbeat = null
  }

  const stream = new ReadableStream<DeliveryFrame>({
    async start(controller) {
      const send = (bytes: Uint8Array, delivered?: () => Promise<void>): void => {
        if (closed) return
        // A throw here means the consumer went away between our writes: the
        // keepalive must not fire uselessly for the rest of a long tool run.
        try {
          controller.enqueue({ bytes, delivered })
        } catch {
          stop()
        }
      }
      // Force headers + first byte onto the wire immediately so the client's
      // fetch() promise resolves and any per-fetch timeout is cleared.
      send(encoder.encode(': open\n\n'))
      heartbeat = periodic('mcp-http.sse-heartbeat', HEARTBEAT_MS, () => {
        const update = answer.progress?.take()
        send(update ? message(update) : encoder.encode(': keepalive\n\n'))
      })
      try {
        send(message(await work(answer.progress?.update)), answer.delivered)
      } catch (err) {
        const error = errorText(err)
        warnLog('SSE stream handler error', { sessionId: answer.sessionId, error })
        send(message(jsonRpcError(answer.id ?? undefined, -32603, error)))
      }
      if (closed) return
      stop()
      try {
        controller.close()
      } catch {
        /* the consumer is gone */
      }
    },
    cancel() {
      // Nothing else is torn down: work() runs to completion on the client and
      // its result is discarded. Destroying the pipe here is what historically
      // resurrected the <synthetic> resume bug.
      stop()
      answer.onDisconnect()
    },
  })

  return new Response(deliveredByteStream(stream), {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // disable nginx/proxy buffering if present
      ...answer.headers,
    },
  })
}
