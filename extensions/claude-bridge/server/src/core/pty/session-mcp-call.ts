// MCP-call routing extracted from session-core.ts (Sprint 5 / Stage E1).
// Server queues an MCP call, ships it over the WS to the client host, awaits the
// response (or denial). Pending calls + their timers live in this module.

import { randomUUID } from 'crypto'
import type { WsMsgMcpResponse, WsMsgMcpDenied } from '../types/ws'
import type { PtySession } from '../types/pty'
import type { PendingMcpCall } from '../types/mcp'
import { eventBus } from '../events/bus'
import { debugLog, warnLog } from '../logging'
import { sendToClient, WS_SEND_MAX_BUFFER } from './session-io'
import { INTERACTIVE_TOOLS } from './interactive-tools'
import { traceSent } from './mcp-trace'
import { MEDIA_URI, readMedia } from '../conversation/media'
import { COMPONENT_URI, listComponentSkills, readComponent } from './user-components'
import { componentSourcePath } from './component-snapshot'

/** Default MCP call timeout — most tools finish well under this. Heavy
 *  fs/shell tools (Grep/Glob/Bash/Read/etc.) hit HEAVY_TOOL_TIMEOUT_MS
 *  instead because on big repos (Rider solutions, node_modules) even a
 *  plain `rg` can genuinely take a minute+, and Bash legitimately runs
 *  `npm install` / `podman build` for many minutes. */
const MCP_CALL_TIMEOUT_MS = 120_000
const HEAVY_TOOL_TIMEOUT_MS = 1_800_000 // 30 minutes
const HEAVY_TOOLS = new Set([
  'Grep',
  'Glob',
  'Read',
  'Bash',
  'PowerShell',
  'Write',
  'Edit',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Monitor',
  // Worktree / LSP — cold-start + indexing on big repos legitimately
  // exceed the 2-min default.
  'EnterWorktree',
  'ExitWorktree',
  'LspDiagnostics',
  'LspHover',
  'LspDefinition',
  'LspReferences',
])
/** Tools of the user's own MCP servers (registered by the client host) may
 *  wait for a person — a picker or an elicitation dialog open for 10 minutes.
 *  The client host bounds such a call itself (idle deadline restarted by
 *  progress, 30-minute total cap in extension `request-deadline.ts`); this
 *  backstop is slightly longer so the host's specific error reaches the CLI. */
const EXTERNAL_TOOL_TIMEOUT_MS = 31 * 60_000

/** Bridge-side deadline of one forwarded tool call; `null` waits for the user. */
export function mcpCallTimeoutMs(session: Pick<PtySession, 'registeredTools'>, toolName: string): number | null {
  if (INTERACTIVE_TOOLS.has(toolName)) return null
  if (HEAVY_TOOLS.has(toolName)) return HEAVY_TOOL_TIMEOUT_MS
  if (session.registeredTools?.some((tool) => tool.name === toolName)) return EXTERNAL_TOOL_TIMEOUT_MS
  return MCP_CALL_TIMEOUT_MS
}

/** Pending MCP calls waiting for a client response. Key = requestId,
 *  shared across all sessions. */
export const pendingMcpCalls = new Map<string, PendingMcpCall>()

/** True iff the given session has any tool call awaiting a client
 *  response — used by the reaper to avoid killing sessions mid-Bash. */
export function hasInflightMcpCall(sessionId: string): boolean {
  for (const [, pending] of pendingMcpCalls) {
    if (pending.sessionId === sessionId) return true
  }
  return false
}

export function sendMcpCall(
  session: PtySession,
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  /** Caller-chosen id, so the caller can read the call's trace (mcp-trace). */
  requestId: string = randomUUID(),
): Promise<unknown> {
  if (signal?.aborted) return Promise.reject(new Error('MCP request cancelled'))
  session.mcpCallCount++
  session.lastActivityAt = new Date()

  eventBus.emit('session:updated', {
    sessionId: session.id,
    mcpCallCount: session.mcpCallCount,
    inputCount: session.inputCount,
    mcpInitialized: session.mcpInitialized,
    mcpLastError: session.mcpLastError,
    lastActivityAt: session.lastActivityAt.toISOString(),
  })

  if (toolName === 'Read' && typeof input.file_path === 'string' && input.file_path.startsWith(MEDIA_URI)) {
    try {
      if (!session.conversation) throw new Error('No active conversation for Bridge media')
      return Promise.resolve(readMedia(session.conversation.dir, input.file_path, input))
    } catch (error) {
      return Promise.reject(error)
    }
  }

  // Use the existing client Read pipeline (including allow/deny/ask and retry).
  // Only an authorized successful read may expose the immutable published copy.
  let componentResult: unknown
  if (toolName === 'Read' && typeof input.file_path === 'string' && input.file_path.startsWith(COMPONENT_URI)) {
    try {
      const uri = input.file_path
      componentResult = readComponent(session, uri, input)
      input = { ...input, file_path: componentSourcePath(session, uri) }
    } catch (error) {
      return Promise.reject(error)
    }
  }

  const message = { type: 'mcp:call', requestId, toolName, input }
  try {
    if (Buffer.byteLength(JSON.stringify(message), 'utf8') > WS_SEND_MAX_BUFFER) {
      return Promise.reject(new Error(`MCP request exceeds transport frame limit: ${toolName}`))
    }
  } catch {
    return Promise.reject(new Error(`MCP request cannot be serialized: ${toolName}`))
  }

  return new Promise((resolveRaw, rejectRaw) => {
    const resolve = (value: unknown): void => {
      signal?.removeEventListener('abort', abort)
      const failed = value && typeof value === 'object' && 'isError' in value && value.isError
      try {
        resolveRaw(
          !failed && toolName === 'ListWorkspaceSkills'
            ? { content: [{ type: 'text', text: JSON.stringify(listComponentSkills(session)) }] }
            : componentResult !== undefined && !failed
              ? componentResult
              : value,
        )
      } catch (error) {
        rejectRaw(error)
      }
    }
    const reject = (error: Error): void => {
      signal?.removeEventListener('abort', abort)
      rejectRaw(error)
    }
    const abort = (): void => {
      // A user interrupt carries its own wording so the tool result says the
      // call was stopped instead of "denied" (INC-2026-0096).
      if (signal?.reason instanceof McpCallInterrupted) {
        interruptPendingCall(session, requestId, signal.reason.message)
        return
      }
      sendToClient(session.ws, { type: 'mcp:cancel', requestId })
      handleMcpDenied(requestId, 'MCP request cancelled')
    }
    // Interactive tools (AskUserQuestion, ExitPlanMode) wait indefinitely —
    // user may think forever. Heavy fs/shell tools get 30 min because on
    // big repos they legitimately can run that long; external MCP tools may
    // wait for a person. Everything else: 2 min.
    const timeoutMs = mcpCallTimeoutMs(session, toolName)
    const timer =
      timeoutMs === null
        ? null
        : setTimeout(() => {
            const pending = pendingMcpCalls.get(requestId)
            if (pending?.retryTimer) clearInterval(pending.retryTimer)
            pendingMcpCalls.delete(requestId)
            reject(new Error(`MCP call timeout (${timeoutMs}ms): ${toolName}`))
          }, timeoutMs)

    // `delivered` — это «кадр ПРИНЯТ транспортом», а не «сокет был открыт».
    // Раньше признак считался по `readyState` ДО отправки и результат
    // `sendToClient` игнорировался, а тот возвращает `false` не только на
    // закрытом сокете: при переполнении исходящего буфера (16 МиБ) кадр
    // отбрасывается, состояние сокета при этом остаётся `OPEN`. Интерактивный
    // запрос без timeout помечался доставленным, не уходил никуда, и
    // `resendUndeliveredMcpCalls` его пропускал — пользователь не получал
    // вопрос, а вызов инструмента вставал навсегда (INC-2026-0011).
    //
    // Запись кладём ДО отправки: ответ клиента приходит отдельным событием
    // цикла и не может обогнать синхронный `sendToClient`, но порядок
    // сохраняет запись валидной даже если это изменится.
    pendingMcpCalls.set(requestId, {
      resolve,
      reject,
      timer,
      toolName,
      input,
      delivered: false,
      createdAt: Date.now(),
      sessionId: session.id,
    })

    const pending = pendingMcpCalls.get(requestId)!
    // Retry only frames the transport refused. Once enqueued, replaying a
    // non-idempotent tool could repeat a write while the client is still working.
    pending.retryTimer = setInterval(() => trySendMcpCall(session, requestId, pending), 1000)
    pending.retryTimer.unref?.()
    trySendMcpCall(session, requestId, pending)
    const delivered = pending.delivered

    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    debugLog('MCP call sent to client host', { sessionId: session.id, requestId, toolName, delivered })
  })
}

/**
 * Re-send calls that never reached a client (issued while the session was
 * detached) to the freshly reattached WS. Delivered calls are left alone —
 * the surviving client may still be executing them and will answer on the
 * new socket.
 */
export function resendUndeliveredMcpCalls(session: PtySession): void {
  for (const [requestId, pending] of pendingMcpCalls) {
    if (pending.sessionId !== session.id || pending.delivered) continue
    if (session.ws.readyState !== 1 /* WS.OPEN */) return
    trySendMcpCall(session, requestId, pending)
    if (!pending.delivered) return
  }
}

/**
 * Redeliver calls that went out on an earlier client socket but that the
 * currently bound client does not hold. A transport-accepted frame on a
 * half-open socket, or a client instance replaced by restart/self-update,
 * never answers; skipping it on reattach left the CLI waiting for the full
 * tool timeout (INC-2026-0093). The client keeps every call it received in
 * its report until the result is delivered, and drops duplicate request ids,
 * so an absent id means this client never got it and resending cannot repeat
 * a side effect on this client.
 */
export function redeliverCallsMissingFromReport(session: PtySession, reportedIds: ReadonlySet<string>): void {
  for (const [requestId, pending] of pendingMcpCalls) {
    if (pending.sessionId !== session.id || !pending.delivered) continue
    if (pending.deliveredTo === session.ws || reportedIds.has(requestId)) continue
    warnLog('MCP call lost with a previous client socket — redelivering', {
      sessionId: session.id,
      requestId,
      toolName: pending.toolName,
      elapsedMs: Date.now() - pending.createdAt,
    })
    pending.delivered = false
    pending.deliveredTo = undefined
    trySendMcpCall(session, requestId, pending)
    if (!pending.delivered && !pending.retryTimer) {
      pending.retryTimer = setInterval(() => trySendMcpCall(session, requestId, pending), 1000)
      pending.retryTimer.unref?.()
    }
  }
}

function trySendMcpCall(session: PtySession, requestId: string, pending: PendingMcpCall): void {
  if (pending.delivered || pendingMcpCalls.get(requestId) !== pending) return
  const ws = session.ws
  pending.delivered = sendToClient(ws, {
    type: 'mcp:call',
    requestId,
    toolName: pending.toolName,
    input: pending.input,
  })
  if (pending.delivered) {
    pending.deliveredTo = ws
    traceSent(requestId)
  }
  if (pending.delivered && pending.retryTimer) {
    clearInterval(pending.retryTimer)
    pending.retryTimer = undefined
    debugLog('MCP request transport accepted', {
      sessionId: session.id,
      requestId,
      toolName: pending.toolName,
      elapsedMs: Date.now() - pending.createdAt,
    })
  }
}

// Bounded acknowledgement history contains IDs only, never tool payloads.
// A lost ack must not turn a settled result into an unknown-request failure.
const settledResults = new Map<string, { sessionId: string; expires: number }>()
const RESULT_ACK_TTL_MS = 120_000
const RESULT_ACK_MAX = 4096

export function settleMcpResult(sessionId: string, outcome: WsMsgMcpResponse | WsMsgMcpDenied): boolean {
  if (outcome.sessionId && outcome.sessionId !== sessionId) return false
  for (const [id, settled] of settledResults) {
    if (Date.now() >= settled.expires) settledResults.delete(id)
  }
  const settled = settledResults.get(outcome.requestId)
  if (settled) return settled.sessionId === sessionId
  const pending = pendingMcpCalls.get(outcome.requestId)
  if (!pending || pending.sessionId !== sessionId) return false
  settledResults.set(outcome.requestId, { sessionId, expires: Date.now() + RESULT_ACK_TTL_MS })
  if (settledResults.size > RESULT_ACK_MAX) settledResults.delete(settledResults.keys().next().value!)
  if (outcome.type === 'mcp:response') handleMcpResponse(outcome.requestId, outcome.result)
  else handleMcpDenied(outcome.requestId, outcome.reason)
  return true
}

export function handleMcpResponse(requestId: string, result: unknown): void {
  const pending = pendingMcpCalls.get(requestId)
  if (!pending) {
    warnLog('MCP response for unknown requestId', { requestId })
    return
  }
  if (pending.timer) clearTimeout(pending.timer)
  if (pending.retryTimer) clearInterval(pending.retryTimer)
  pendingMcpCalls.delete(requestId)
  const durationMs = Date.now() - pending.createdAt
  debugLog('MCP response received', { requestId, toolName: pending.toolName, durationMs })
  pending.resolve(result)
}

export function handleMcpDenied(requestId: string, reason: string): void {
  const pending = pendingMcpCalls.get(requestId)
  if (!pending) return
  if (pending.timer) clearTimeout(pending.timer)
  if (pending.retryTimer) clearInterval(pending.retryTimer)
  pendingMcpCalls.delete(requestId)
  debugLog('MCP call denied', { requestId, toolName: pending.toolName, reason })
  pending.reject(new Error(`Tool denied by user: ${reason}`))
}

/** Abort reason of a tool call the user stopped (Stop button or the CLI's
 *  `notifications/cancelled`). Distinguishes an interrupt from a dropped request. */
export class McpCallInterrupted extends Error {
  constructor() {
    super('Interrupted by user; the client host was told to stop this tool call')
    this.name = 'McpCallInterrupted'
  }
}

function interruptPendingCall(session: PtySession, requestId: string, reason: string): boolean {
  const pending = pendingMcpCalls.get(requestId)
  if (!pending || pending.sessionId !== session.id) return false
  // An undelivered call is simply never sent; a delivered one is running on the
  // client host, which kills the process tree it started for this request.
  if (pending.delivered) sendToClient(session.ws, { type: 'mcp:cancel', requestId })
  if (pending.timer) clearTimeout(pending.timer)
  if (pending.retryTimer) clearInterval(pending.retryTimer)
  pendingMcpCalls.delete(requestId)
  // The client still reports the outcome of the stopped call; acknowledge it
  // as settled so its outbox does not retry a result nobody waits for.
  settledResults.set(requestId, { sessionId: session.id, expires: Date.now() + RESULT_ACK_TTL_MS })
  if (settledResults.size > RESULT_ACK_MAX) settledResults.delete(settledResults.keys().next().value!)
  debugLog('MCP call interrupted', { sessionId: session.id, requestId, toolName: pending.toolName })
  pending.reject(new Error(reason))
  return true
}

/** Stop every tool call of ONE session that is waiting for the client host.
 *  The turn that issued them is over, so nothing will consume their results. */
export function interruptPendingForSession(session: PtySession): number {
  const reason = new McpCallInterrupted().message
  let stopped = 0
  for (const [requestId, pending] of [...pendingMcpCalls]) {
    if (pending.sessionId === session.id && interruptPendingCall(session, requestId, reason)) stopped++
  }
  return stopped
}

/** Reject all pending MCP calls — used on graceful shutdown. */
export function rejectAllPending(reason: string): void {
  settledResults.clear()
  for (const [, pending] of pendingMcpCalls) {
    if (pending.timer) clearTimeout(pending.timer)
    if (pending.retryTimer) clearInterval(pending.retryTimer)
    pending.reject(new Error(reason))
  }
  pendingMcpCalls.clear()
}

/** Reject + clear the pending MCP calls belonging to ONE session. Called when a
 *  session is destroyed (tab close / reap) so its in-flight calls don't leak —
 *  especially INTERACTIVE tools (AskUserQuestion/ExitPlanMode), whose promise has
 *  no timeout and would otherwise keep its SSE stream + heartbeat interval alive
 *  forever. */
export function rejectPendingForSession(sessionId: string, reason: string): void {
  for (const [id, settled] of settledResults) {
    if (settled.sessionId === sessionId) settledResults.delete(id)
  }
  for (const [id, pending] of pendingMcpCalls) {
    if (pending.sessionId !== sessionId) continue
    if (pending.timer) clearTimeout(pending.timer)
    if (pending.retryTimer) clearInterval(pending.retryTimer)
    pendingMcpCalls.delete(id)
    pending.reject(new Error(reason))
  }
}
