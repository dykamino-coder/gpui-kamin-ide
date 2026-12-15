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
import { clientTool, DEFAULT_CALL_MS, LONG_CALL_MS, EXTERNAL_CALL_MAX_MS } from '../../shared/client-tools'
import { writeWithTaskHooks } from '../hooks/task-completed'
import { permissionOffer } from '../hooks/permission-request'
import { mcpCallFrame } from './mcp-progress'
import { traceSent } from './mcp-trace'
import { MEDIA_URI, readMedia } from '../conversation/media'
import { COMPONENT_URI, listComponentSkills, readComponent } from './user-components'

/** Match the client executor's built-in priority. External servers have an
 * extra minute to return their own timeout error after the client limit. */
export function mcpCallTimeoutMs(session: Pick<PtySession, 'registeredTools'>, toolName: string): number | null {
  const builtin = clientTool(toolName)
  if (builtin) return builtin.timeoutMs
  if (toolName === 'WebSearch' || toolName === 'Monitor') return LONG_CALL_MS
  if (session.registeredTools?.some((tool) => tool.name === toolName)) return EXTERNAL_CALL_MAX_MS + 60_000
  return DEFAULT_CALL_MS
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
  onProgress?: PendingMcpCall['onProgress'],
): Promise<unknown> {
  if (signal?.aborted) return Promise.reject(new Error('MCP request cancelled'))
  if (toolName === 'TodoWrite')
    return writeWithTaskHooks(session, requestId, input.todos, signal, (completion, creation) =>
      sendWorkspaceCall(session, toolName, input, signal, requestId, onProgress, completion, creation),
    )
  return sendWorkspaceCall(session, toolName, input, signal, requestId, onProgress)
}

function sendWorkspaceCall(
  session: PtySession,
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal | undefined,
  requestId: string,
  onProgress?: PendingMcpCall['onProgress'],
  taskCompletionHook?: boolean,
  taskCreationHook?: boolean,
): Promise<unknown> {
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
      const { source, content } = readComponent(session, input.file_path, input)
      if (!source) throw new Error('Component has no authenticated source path; synchronize configuration again')
      componentResult = { content }
      input = { ...input, file_path: source }
    } catch (error) {
      return Promise.reject(error)
    }
  }

  const message = {
    ...mcpCallFrame(requestId, { toolName, input, onProgress }),
    ...permissionOffer(session, toolName),
    taskCompletionHook,
    taskCreationHook,
  }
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
      const reason = signal?.reason
      const interrupted = reason instanceof McpCallInterrupted
      interruptPendingCall(session, requestId, interrupted ? reason.message : 'MCP request cancelled', interrupted)
    }
    // Progress never extends the bridge's absolute deadline.
    const timeoutMs = mcpCallTimeoutMs(session, toolName)
    const timer =
      timeoutMs === null
        ? null
        : setTimeout(() => {
            interruptPendingCall(session, requestId, `MCP call timeout (${timeoutMs}ms): ${toolName}`, false)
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
      onProgress,
      taskCompletionHook,
      taskCreationHook,
      delivered: false,
      createdAt: Date.now(),
      sessionId: session.id,
    })

    const pending = pendingMcpCalls.get(requestId)!
    trySendMcpCall(session, requestId, pending, message)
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
  }
}

function trySendMcpCall(
  session: PtySession,
  requestId: string,
  pending: PendingMcpCall,
  frame?: Record<string, unknown>,
): void {
  if (pending.delivered || pendingMcpCalls.get(requestId) !== pending) return
  const ws = session.ws
  pending.delivered = sendToClient(
    ws,
    frame ?? {
      ...mcpCallFrame(requestId, pending),
      ...permissionOffer(session, pending.toolName),
      taskCompletionHook: pending.taskCompletionHook,
      taskCreationHook: pending.taskCreationHook,
    },
  )
  if (!pending.delivered) {
    // Retry only refused frames. An accepted write must never run twice.
    if (!pending.retryTimer && pendingMcpCalls.get(requestId) === pending) {
      pending.retryTimer = setInterval(() => trySendMcpCall(session, requestId, pending), 1000)
      pending.retryTimer.unref?.()
    }
    return
  }
  pending.deliveredTo = ws
  traceSent(requestId)
  if (pending.retryTimer) {
    clearInterval(pending.retryTimer)
    pending.retryTimer = undefined
  }
  debugLog('MCP request transport accepted', {
    sessionId: session.id,
    requestId,
    toolName: pending.toolName,
    elapsedMs: Date.now() - pending.createdAt,
  })
}

// Bounded acknowledgement history contains IDs only, never tool payloads.
// A lost ack must not turn a settled result into an unknown-request failure.
const settledResults = new Map<string, { sessionId: string; expires: number }>()
const RESULT_ACK_TTL_MS = 120_000
const RESULT_ACK_MAX = 4096

// Check expiry by key and cap retained IDs without scanning unrelated sessions.
function rememberResult(requestId: string, sessionId: string): void {
  const now = Date.now()
  // Equal TTLs keep the oldest entries first. Stop at the first live ID.
  for (const [id, entry] of settledResults) {
    if (entry.expires > now && settledResults.size < RESULT_ACK_MAX) break
    settledResults.delete(id)
  }
  settledResults.set(requestId, { sessionId, expires: now + RESULT_ACK_TTL_MS })
}

export function reportMcpProgress(sessionId: string, requestId: string, step: number): void {
  const pending = pendingMcpCalls.get(requestId)
  if (pending?.sessionId === sessionId && pending.delivered) pending.onProgress?.(step)
}

export function settleMcpResult(sessionId: string, outcome: WsMsgMcpResponse | WsMsgMcpDenied): boolean {
  if (outcome.sessionId && outcome.sessionId !== sessionId) return false
  const settled = settledResults.get(outcome.requestId)
  if (settled) {
    if (settled.expires > Date.now()) return settled.sessionId === sessionId
    settledResults.delete(outcome.requestId)
  }
  const pending = pendingMcpCalls.get(outcome.requestId)
  if (!pending || pending.sessionId !== sessionId) return false
  rememberResult(outcome.requestId, sessionId)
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

function interruptPendingCall(session: PtySession, requestId: string, reason: string, acknowledge = true): boolean {
  const pending = pendingMcpCalls.get(requestId)
  if (!pending || pending.sessionId !== session.id) return false
  // An undelivered call is simply never sent; a delivered one is running on the
  // client host, which kills the process tree it started for this request.
  if (pending.delivered) sendToClient(session.ws, { type: 'mcp:cancel', requestId })
  if (pending.timer) clearTimeout(pending.timer)
  if (pending.retryTimer) clearInterval(pending.retryTimer)
  pendingMcpCalls.delete(requestId)
  // Expired requests still reject late results, even when the host is asked to stop.
  if (acknowledge && pending.delivered) rememberResult(requestId, session.id)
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
