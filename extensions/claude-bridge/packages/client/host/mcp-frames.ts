import type { ClientMessage } from '../session/client-frames.js'
// The server frames about this tab's tool calls, read by TabMcpCalls.
import type { TabMcpCalls } from './mcp-calls.js'
import type { McpCall, McpOutcome } from './mcp-types.js'

type Frame = { type: string; [field: string]: unknown }
type AckFrame = { sessionId: string; requestId: string; accepted: boolean; executorId?: string; taskOwner?: string }

/** True when the frame was consumed; a new `mcp:call` goes on to the host's handler. */
export function receiveMcpFrame<C extends McpCall, O extends McpOutcome, D>(tab: TabMcpCalls<C, O, D>, msg: Frame): boolean {
  const port = tab.port
  const requestId = msg.requestId as string
  switch (msg.type) {
    case 'commands:request':
      port.send({
        type: 'commands:report',
        report: {
          calls: [...tab.calls]
            .filter(([, call]) => !call.taskOwner || call.taskOwner === tab.owner)
            .slice(0, 128)
            .map(([id, call]) => ({ id, output: call.output?.last() ?? '', ...(tab.permissions.has(id) ? { waiting: true as const } : {}) })),
          shells: port.shells.snapshot(tab.owner),
        },
      })
      return true
    case 'commands:stop-shell':
      if (msg.owner === tab.owner) port.shells.stop(tab.owner, msg.id as string)
      return true
    case 'mcp:todo-result':
      tab.calls.get(requestId)?.finishTaskHook?.(msg.allowed as boolean, msg.reason as string | undefined)
      return true
    case 'mcp:permission-result':
      tab.calls.get(requestId)?.finishPermissionHook?.(msg.ask as boolean, msg.reason as string | undefined)
      return true
    case 'mcp:cancel': {
      const owner = msg.taskOwner as string | undefined
      if (owner === tab.owner && owner) port.existingExecutor()?.cancel(owner, requestId)
      tab.cancel(requestId, owner)
      return true
    }
    case 'mcp:call':
    case 'mcp:task-status':
      if (!msg.executorId) return tab.seen(requestId)
      durable(tab, msg)
      return true
    case 'mcp:receipt-ack':
      if (msg.sessionId === tab.sessionId)
        void tab.executor.release(msg, tab.owner).catch((error) => port.warn('[Bridge] MCP receipt cleanup failed; announcement will retry', error))
      return true
    case 'mcp:result-ack':
      acknowledged(tab, msg as unknown as AckFrame)
      return true
  }
  return false
}

/** An offer or a status question of a durable call: the executor answers it. */
function durable<C extends McpCall, O extends McpOutcome, D>(tab: TabMcpCalls<C, O, D>, msg: Frame): void {
  const sessionId = tab.sessionId
  if (!sessionId) return
  const port = tab.port
  const transport = {
    ...tab.bound(sessionId),
    send: (frame: ClientMessage) => port.send(frame),
    deliver: (outcome: O) => port.results.deliver(sessionId, outcome),
  }
  void (
    msg.type === 'mcp:task-status'
      ? tab.executor.status(msg, transport)
      : tab.executor.offer(msg, { ...transport, execute: (offer) => port.run(offer) })
  ).catch((error) => {
    port.warn('[Bridge] Durable MCP offer/outcome will be retried', error)
    port.deliveryFailed()
  })
}

/** The server acknowledged a result; a durable one is acknowledged locally
 *  first, and the outcome is retransmitted until that acknowledgement is durable. */
function acknowledged<C extends McpCall, O extends McpOutcome, D>(tab: TabMcpCalls<C, O, D>, msg: AckFrame): void {
  const port = tab.port
  if (msg.sessionId === tab.sessionId && tab.calls.has(msg.requestId)) tab.recent.set(msg.requestId, Date.now() + 120_000)
  if (!msg.executorId || msg.sessionId !== tab.sessionId) return port.results.acknowledge(msg.sessionId, msg.requestId, msg.accepted)
  const socket = port.socket()
  const owner = tab.owner
  void tab.executor
    .acknowledge(msg, owner)
    .then((accepted) => {
      if (!accepted) return
      port.results.acknowledge(msg.sessionId, msg.requestId, msg.accepted)
      if (msg.accepted && msg.taskOwner === owner && port.socket() === socket && tab.sessionId === msg.sessionId)
        port.send({
          type: 'mcp:receipt',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          taskOwner: msg.taskOwner!,
          executorId: msg.executorId!,
          state: 'acknowledged',
        })
    })
    .catch((error) => port.warn('[Bridge] MCP receipt acknowledgement will be retried', error))
}
