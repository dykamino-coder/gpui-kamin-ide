// ============================================================================
// MCP tool-list change delivery — `notifications/tools/list_changed`
// ============================================================================
//
// The extension pushes a complete external-tool snapshot over WS
// (`mcp:register-external-tools`) whenever plugins/connectors are installed,
// enabled, disabled or reloaded. Before this module the server only replaced
// `session.registeredTools`; the running Claude CLI kept the catalog from its
// first `tools/list` until a reconnect/respawn (INC-2026-0042).
//
// MCP Streamable HTTP lets a client open a GET SSE stream for server-initiated
// messages. Claude CLI opens it right after `notifications/initialized` is
// accepted, and on `notifications/tools/list_changed` (capability
// `tools.listChanged: true`, CLI ≥ 2.1.0) it re-requests `tools/list` on the
// same connection — no reconnect, no respawn.
//
// Lifecycle contract (see the INC-2026-0042 research boundary):
// - at most ONE stream per MCP client of a session (mcp-tool-streams.ts);
// - streams are keyed by the authenticated session id (no cross-session);
// - the outgoing queue is bounded. `list_changed` carries no payload and the
//   CLI always re-reads the CURRENT snapshot, so any number of changes that
//   happen while the reader is behind collapse into one dirty flag, sent when
//   the reader pulls again. A reader that stays full across several keepalive
//   ticks is treated as stalled: the stream is closed with a warning and its
//   unsent change is kept as the pending flag below;
// - a change while a client has no stream is kept as a pending flag;
// - the stream ends when the request is aborted, when keepalive finds the
//   session gone, or on teardown.
// Only the tools catalog is announced: resources/prompts keep their old
// capabilities (no listChanged) because they have no change producer here.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#listening-for-messages-from-the-server
// https://modelcontextprotocol.io/specification/2025-11-25/server/tools#list-changed-notification

import { debugLog, warnLog } from '../logging'
import { periodic, type Periodic } from '../utils/periodic-timers'
import type { ToolDefinition } from '../types/pty'
import { countToolListChanged } from './tool-schema-counters'
import {
  addStream,
  markPending,
  notifyToolListChanged,
  removeStream,
  replaceStream,
  takePending,
  type NotificationStream,
} from './mcp-tool-streams'
export {
  MAX_PENDING_SESSIONS,
  closeToolNotificationStream,
  hasPendingToolNotification,
  hasToolNotificationStream,
  notifyTaskChanged,
  notifyToolListChanged,
  pendingToolNotificationCount,
  type NotifyResult,
} from './mcp-tool-streams'

export const KEEPALIVE_MS = 25_000
/** Frames the stream may hold for a slow reader (headers flush + one change +
 *  keepalives). Changes coalesce at this limit; controlled subscription shutdown
 *  may append one final response before closing. */
export const STREAM_QUEUE_FRAMES = 4
/** Consecutive keepalive ticks with a full queue before the reader counts as
 *  stalled and the stream is closed. */
export const STALLED_KEEPALIVE_TICKS = 3
const encoder = new TextEncoder()

export interface DeliveryFrame {
  bytes: Uint8Array
  delivered?: () => Promise<void>
}

/** No prefetch: acknowledge a frame only when the HTTP consumer pulls it.
 * Bookkeeping failure cannot replace a factual response with an error. */
export function deliveredByteStream(source: ReadableStream<DeliveryFrame>): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const frame = await reader.read()
        if (frame.done) {
          controller.close()
          return
        }
        controller.enqueue(frame.value.bytes)
        try {
          await frame.value.delivered?.()
        } catch (error) {
          warnLog('MCP result delivery bookkeeping failed', { error: String(error) })
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
}

export const TOOLS_LIST_CHANGED = 'notifications/tools/list_changed'
let nextStreamId = 1

function frame(message: unknown): string {
  return `event: message\ndata: ${JSON.stringify(message)}\n\n`
}

const LIST_CHANGED_FRAME = encoder.encode(frame({ jsonrpc: '2.0', method: TOOLS_LIST_CHANGED }))
const OPEN_FRAME = encoder.encode(': open\n\n')
const KEEPALIVE_FRAME = encoder.encode(': keepalive\n\n')

/**
 * Open the server→client SSE stream of one MCP client of the session. Replaces
 * any earlier stream of the same client. `isAlive` is checked on every keepalive
 * so a stream never outlives its session even if the teardown hook is missed;
 * `signal` (the request's abort signal) ends it as soon as the client goes away.
 */
export function openToolNotificationStream(
  sessionId: string,
  isAlive: () => boolean,
  signal?: AbortSignal,
  subscription?: { id: string | number; toolsListChanged: boolean; taskIds?: string[] },
  client = '',
): Response {
  replaceStream(sessionId, client)

  const listFrame = subscription
    ? encoder.encode(
        frame({
          jsonrpc: '2.0',
          method: TOOLS_LIST_CHANGED,
          params: { _meta: { 'io.modelcontextprotocol/subscriptionId': subscription.id } },
        }),
      )
    : LIST_CHANGED_FRAME
  const id = nextStreamId++
  let closed = false
  // A change the reader has not received yet (queue was full). At most one.
  let dirty = false
  const taskUpdates = new Map<string, DeliveryFrame>()
  let stalledTicks = 0
  let timer: Periodic | null = null
  let ctrl: ReadableStreamDefaultController<DeliveryFrame> | null = null

  const onAbort = (): void => finish('request-aborted')

  /** Enqueue only when the reader has room; never grows the queue past its
   *  high-water mark. */
  const offer = (bytes: Uint8Array, delivered?: () => Promise<void>): boolean => {
    if (closed || !ctrl) return false
    const room = ctrl.desiredSize
    if (room === null || room <= 0) return false
    try {
      ctrl.enqueue({ bytes, delivered })
      return true
    } catch {
      finish('enqueue-failed')
      return false
    }
  }
  /** Leave the registry; an unsent change survives as the pending flag. */
  const detach = (): void => {
    timer?.clear()
    signal?.removeEventListener('abort', onAbort)
    removeStream(sessionId, client, id)
    if (dirty) {
      dirty = false
      markPending(sessionId, client, 'stream-closed')
    }
  }
  function finish(reason: string): void {
    if (closed) return
    closed = true
    detach()
    try {
      // Controlled shutdown completes the subscriptions/listen request. A
      // disconnected/stalled reader instead reconnects and fetches task state.
      if (subscription && ['session-gone', 'replaced-or-teardown'].includes(reason)) {
        ctrl?.enqueue({
          bytes: encoder.encode(frame({ jsonrpc: '2.0', id: subscription.id, result: { resultType: 'complete' } })),
        })
      }
      ctrl?.close()
    } catch {
      /* consumer already gone */
    }
    debugLog('MCP notification stream closed', { sessionId, streamId: id, reason })
  }

  const handle: NotificationStream = {
    id,
    notify() {
      if (closed) return 'closed'
      if (subscription && !subscription.toolsListChanged) return 'sent'
      if (offer(listFrame)) {
        dirty = false
        return 'sent'
      }
      dirty = true
      return 'coalesced'
    },
    task(task, delivered) {
      const taskId = String(task.taskId)
      if (!subscription?.taskIds?.includes(taskId) || closed) return
      const bytes = encoder.encode(
        frame({
          jsonrpc: '2.0',
          method: 'notifications/tasks',
          params: { ...task, _meta: { 'io.modelcontextprotocol/subscriptionId': subscription.id } },
        }),
      )
      if (offer(bytes, delivered)) {
        taskUpdates.delete(taskId)
      } else taskUpdates.set(taskId, { bytes, delivered })
    },
    close: () => finish('replaced-or-teardown'),
  }

  const body = new ReadableStream<DeliveryFrame>(
    {
      start(controller) {
        ctrl = controller
        // First bytes flush headers so the client's fetch resolves immediately.
        offer(
          subscription
            ? encoder.encode(
                frame({
                  jsonrpc: '2.0',
                  method: 'notifications/subscriptions/acknowledged',
                  params: {
                    _meta: { 'io.modelcontextprotocol/subscriptionId': subscription.id },
                    notifications: {
                      ...(subscription.toolsListChanged ? { toolsListChanged: true } : {}),
                      ...(subscription.taskIds?.length ? { taskIds: subscription.taskIds } : {}),
                    },
                  },
                }),
              )
            : OPEN_FRAME,
        )
        if (takePending(sessionId, client) && (!subscription || subscription.toolsListChanged)) dirty = true
        if (dirty && offer(listFrame)) dirty = false
        timer = periodic('mcp-notify.keepalive', KEEPALIVE_MS, () => {
          if (!isAlive()) {
            finish('session-gone')
            return
          }
          if (offer(KEEPALIVE_FRAME)) {
            stalledTicks = 0
            return
          }
          stalledTicks += 1
          if (stalledTicks >= STALLED_KEEPALIVE_TICKS) {
            warnLog('MCP notification stream stalled — closing', { sessionId, streamId: id, ticks: stalledTicks })
            finish('stalled-reader')
          }
        })
      },
      pull() {
        // The reader drained the queue: deliver the coalesced change, once.
        stalledTicks = 0
        if (dirty && offer(listFrame)) dirty = false
        for (const [taskId, update] of taskUpdates) {
          if (!offer(update.bytes, update.delivered)) break
          taskUpdates.delete(taskId)
        }
      },
      cancel() {
        if (closed) return
        closed = true
        detach()
        debugLog('MCP notification stream closed', { sessionId, streamId: id, reason: 'reader-cancelled' })
      },
    },
    new CountQueuingStrategy({ highWaterMark: STREAM_QUEUE_FRAMES }),
  )

  if (signal) {
    if (signal.aborted) queueMicrotask(onAbort)
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  addStream(sessionId, client, handle)
  debugLog('MCP notification stream opened', { sessionId, streamId: id, client })

  return new Response(deliveredByteStream(body), {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...(!subscription ? { 'Mcp-Session-Id': sessionId } : {}),
    },
  })
}

/** Semantic catalog identity: names, descriptions and schemas, order-free. */
export function toolCatalogFingerprint(tools: readonly ToolDefinition[]): string {
  return JSON.stringify(
    tools
      .map((t) => [t.name, t.description ?? '', t.inputSchema ?? null] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  )
}

interface ToolCatalogHolder {
  id: string
  registeredTools: ToolDefinition[]
  mcpInitialized: boolean
}

/**
 * Replace the session's external-tool snapshot and, when the semantic catalog
 * changed for a CLI that already initialized MCP, announce it. Before
 * `initialize` the CLI's first `tools/list` reads the snapshot anyway.
 * Returns whether the catalog changed.
 */
export function replaceRegisteredTools(session: ToolCatalogHolder, tools: ToolDefinition[], reason: string): boolean {
  const changed = toolCatalogFingerprint(session.registeredTools) !== toolCatalogFingerprint(tools)
  session.registeredTools = tools
  if (!changed || !session.mcpInitialized) return changed
  const delivery = notifyToolListChanged(session.id)
  countToolListChanged(session, reason, tools.length, delivery)
  return changed
}
