// ============================================================================
// MCP HTTP Handler — receives JSON-RPC from Claude CLI, routes to client host
// ============================================================================
//
// Claude CLI spawned with settings.json pointing MCP server to:
//   http://localhost:3456/mcp/<sessionId>
//
// This handler:
// 1. Receives JSON-RPC requests (tools/list, tools/call, initialize)
// 2. For tools/call: forwards to the VSIX bridge host via WS, waits for response
// 3. For tools/list: returns the list of MCP tools
// 4. For initialize: returns server info

import type { Context } from 'hono'
import crypto from 'crypto'
import { codexToolCall, hookToolError } from '../hooks/codex-tool-hooks'
import { MODERN_MCP, TASK_EXTENSION, modernRequest, record, supportsTasks } from './mcp-modern'
import { awaitMcpTask, cancelMcpTask, createMcpTask, mcpTasks, resolveMcpEndpoint, notifyMcpTask } from './mcp-tasks'
import { cancelForegroundCalls, trackForegroundCall } from './mcp-foreground-calls'
import { McpCallInterrupted } from './session-mcp-call'
import { TASK_LIMITS, taskPending, taskView, type TaskRecord } from './mcp-task-store'
import { requestTaskCancellation, runTaskShellTool } from './mcp-task-shell-tools'
import { TaskAdmissionError, TaskPersistenceQueueError } from './mcp-task-admission'
import { debugLog, warnLog, errorLog } from '../logging'
import { getSession, sendMcpCall } from './session-manager'
import { traceEnd, traceStart, type McpPhases } from './mcp-trace'
import { eventBus } from '../events/bus'
import type { PtySession, ToolDefinition } from './types'
import { getSessionWs } from './session-ws'
import { sendToClient } from './session-io'
import { MCP_TOOLS } from './mcp-tools-defs'
import {
  hasWorkspaceSkills,
  isUndeclaredBuiltin,
  mcpToolsFor,
  undeclaredToolMessage,
  WORKSPACE_SKILLS_TOOL,
} from './host-declaration'
import { mcpInstructions } from './mcp-instructions'
import { matchesResourceTemplate } from './resource-template'
import { deliveredByteStream, openToolNotificationStream, type DeliveryFrame } from './mcp-tool-notify'
import { PROJECT_SESSION_TOOLS, isProjectSessionTool, projectSessionToolsEnabled } from '../project-sessions/tools'
import { runForSession } from '../project-sessions/session-glue'
import { observeMcpCatalog, observeMcpCall } from '../stats/mcp-catalog'
import { noteMcpToolsListed } from './mcp-tools-listed'
import { advertisedTool, sessionToolCatalog } from './mcp-session-catalog'
import { engineDriver } from './engine-drivers'
import { engineOrLegacy } from '../engine/engines'
import { GATEWAY_PLAN_TOOLS, runPlanModeTool } from './plan-mode-gateway'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'

export { MCP_TOOLS } from './mcp-tools-defs'

const MCP_LOG_MAX = 50 // keep last N entries per session

// Claude CLI writes any MCP result longer than the tool's result size limit
// (50,000 characters by default in 2.1.322) to a tool-results file next to its
// transcript and hands the model a 2 KB preview. That file lives in this
// container; the model's Read runs on the client host and cannot open it, so
// the rest of the result is lost. Every tool in tools/list therefore declares
// `_meta["anthropic/maxResultSizeChars"]` at the CLI's 500K ceiling (see
// withResultSize), and results are truncated below that same ceiling here, so
// no result is ever spilled.
const MCP_PER_RESULT_CEILING = 500_000
// Reserve space for the [Output truncated…] marker so the notice itself
// never pushes us past the cap. Budget is generous — marker lines are ~400
// chars, 2 KB leaves headroom for tool-name formatting and future notes.
const TRUNCATION_NOTICE_RESERVE = 2_048
const DEFAULT_TRUNCATION_BUDGET = MCP_PER_RESULT_CEILING - TRUNCATION_NOTICE_RESERVE

/** A tools/list entry that lets the CLI keep results up to the ceiling inline. */
export function withResultSize<T extends object>(tool: T): T & { _meta: Record<string, unknown> } {
  const meta = (tool as { _meta?: Record<string, unknown> })._meta
  return { ...tool, _meta: { ...meta, 'anthropic/maxResultSizeChars': MCP_PER_RESULT_CEILING } }
}
export function truncateMcpResult(result: Record<string, unknown>, toolName: string): Record<string, unknown> {
  const content = result.content as Array<Record<string, unknown>> | undefined
  if (!Array.isArray(content)) return result

  // Honor `_meta["anthropic/maxResultSizeChars"]` opt-in (MCP 2.1.91+).
  // Falls back to default cap when absent or out of range.
  const meta = result._meta as Record<string, unknown> | undefined
  const metaCap = meta?.['anthropic/maxResultSizeChars']
  let budget = DEFAULT_TRUNCATION_BUDGET
  if (typeof metaCap === 'number' && Number.isFinite(metaCap) && metaCap > 0) {
    budget = Math.min(metaCap, MCP_PER_RESULT_CEILING) - TRUNCATION_NOTICE_RESERVE
  }
  let remaining = budget
  let truncated = false
  let droppedBytes = 0
  const newContent: Array<Record<string, unknown>> = []
  for (const block of content) {
    if (block.type !== 'text' || typeof block.text !== 'string') {
      newContent.push(block)
      continue
    }
    const text = block.text as string
    if (text.length <= remaining) {
      newContent.push(block)
      remaining -= text.length
      continue
    }
    if (remaining > 0) {
      newContent.push({ ...block, text: text.slice(0, remaining) })
      droppedBytes += text.length - remaining
      remaining = 0
    } else {
      droppedBytes += text.length
    }
    truncated = true
  }
  if (truncated) {
    newContent.push({
      type: 'text',
      text: `\n\n[Output truncated by bridge — kept ${Math.round(budget / 1000)} KB, dropped ~${Math.ceil(droppedBytes / 1000)} KB. Tool: ${toolName}. This cap protects against Claude CLI spilling to a file the client can't read. Narrow the query (path, pattern, -C, head_limit / offset) to see more.]`,
    })
    return { ...result, content: newContent }
  }
  return result
}

function logMcpRequest(
  session: PtySession,
  method: string,
  status: 'ok' | 'error',
  error?: string,
  durationMs?: number,
  stickyError = true,
  phases?: McpPhases,
): void {
  session.mcpLog.push({ ts: Date.now(), method, status, error, durationMs, ...(phases ? { phases } : {}) })
  if (phases) debugLog('MCP tool call phases', { sessionId: session.id, method, durationMs, ...phases })
  if (session.mcpLog.length > MCP_LOG_MAX) {
    session.mcpLog = session.mcpLog.slice(-MCP_LOG_MAX)
  }
  if (status === 'error' && error && stickyError) {
    session.mcpLastError = error
  }
}

// ---------------------------------------------------------------------------
// MCP Tool definitions live in `mcp-tools-defs.ts` (extracted in Sprint 2 /
// Stage C, C5). MCP_TOOL_NAMES stays here as the dependency-free derivation
// other modules import — keeping it next to the JSON-RPC handler also makes
// it the natural pickup point for tools/list responses.
// ---------------------------------------------------------------------------

/** Names of every tool we advertise via tools/list. Derived from MCP_TOOLS so
 *  there's only one source of truth — when you add a tool to MCP_TOOLS it
 *  automatically appears here, and `session-core.ts:DISALLOWED_BUILTIN_TOOLS`
 *  picks it up to deny the matching CLI native (so the model uses our MCP
 *  version instead of the CLI's own implementation). */
export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOLS.map((t) => t.name)

// ---------------------------------------------------------------------------
// JSON-RPC helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// JSON-RPC request types — discriminated by `method`. Sprint 2 / Stage B (B1).
// Replaces the `JsonRpcRequest { method: string }` shape that left every
// `body.params` typed as `Record<string, unknown>`. Each variant declares the
// concrete params shape the MCP spec defines for that method, so the switch
// in `handleMcpRequest` narrows automatically and tool-name / arg lookups
// stop needing `as any` casts.
//
// Spec reference:
//   https://modelcontextprotocol.io/specification/2024-11-05/server/
// ---------------------------------------------------------------------------

interface JsonRpcEnvelope {
  jsonrpc: '2.0'
  id?: string | number
}

export interface InitializeRequest extends JsonRpcEnvelope {
  method: 'initialize'
  params?: {
    protocolVersion?: string
    capabilities?: Record<string, unknown>
    clientInfo?: { name?: string; version?: string }
  }
}

export interface ToolsListRequest extends JsonRpcEnvelope {
  method: 'tools/list'
  params?: { cursor?: string }
}

export interface ToolsCallRequest extends JsonRpcEnvelope {
  method: 'tools/call'
  params?: {
    name: string
    arguments?: Record<string, unknown>
  }
}

export interface ResourcesListRequest extends JsonRpcEnvelope {
  method: 'resources/list'
  params?: { cursor?: string }
}

export interface ResourcesReadRequest extends JsonRpcEnvelope {
  method: 'resources/read'
  params?: { uri: string }
}

export interface PromptsListRequest extends JsonRpcEnvelope {
  method: 'prompts/list'
  params?: { cursor?: string }
}

export interface PromptsGetRequest extends JsonRpcEnvelope {
  method: 'prompts/get'
  params?: { name: string; arguments?: Record<string, unknown> }
}

export interface NotificationRequest extends JsonRpcEnvelope {
  method: `notifications/${string}`
  params?: Record<string, unknown>
}

/** Fallback shape — anything we don't have a concrete variant for yet. */
export interface UnknownRequest extends JsonRpcEnvelope {
  method: string
  params?: Record<string, unknown>
}

export type JsonRpcRequest =
  | InitializeRequest
  | ToolsListRequest
  | ToolsCallRequest
  | ResourcesListRequest
  | ResourcesReadRequest
  | PromptsListRequest
  | PromptsGetRequest
  | NotificationRequest
  | UnknownRequest

export function jsonRpcResponse(id: string | number | undefined, result: unknown) {
  return { jsonrpc: '2.0', id, result }
}

export function jsonRpcError(
  id: string | number | undefined,
  code: number,
  message: string,
  data?: Record<string, unknown>,
) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data ? { data } : {}) },
  }
}

/** Constant-time string equality for the bearer-token check. A length mismatch
 *  short-circuits (the expected `Bearer <uuid>` length is fixed, so this leaks
 *  nothing useful); equal-length inputs go through crypto.timingSafeEqual. */
function timingSafeEqualStr(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== 'string') return false
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Handle MCP HTTP request from Claude CLI.
 * Route: POST /mcp/:sessionId
 *
 * Implements MCP Streamable HTTP transport:
 * - Requests (with id): return JSON-RPC response with Mcp-Session-Id header
 * - Notifications (without id): return 202 Accepted
 */
export async function handleMcpRequest(c: Context): Promise<Response> {
  const endpointId = c.req.param('sessionId')
  const resolvedSession = endpointId ? (getSession(endpointId) ?? resolveMcpEndpoint(endpointId)) : undefined
  const sessionId = resolvedSession?.id ?? endpointId
  if (!sessionId) {
    return c.json(jsonRpcError(undefined, -32000, 'sessionId is required'), 400)
  }

  // Validate session exists
  const session = resolvedSession
  if (!session) {
    return c.json(jsonRpcError(undefined, -32000, `Session ${sessionId} not found`), 404)
  }

  // Validate MCP auth token — prevents external access to tool endpoints.
  // Constant-time compare so a co-located attacker can't recover the per-session
  // token byte-by-byte via response-timing (uuid entropy makes this impractical
  // anyway, but timing-safe is the correct default for a bearer check).
  const authHeader = c.req.header('authorization')
  const expectedToken = `Bearer ${session.mcpEndpoint && session.mcpEndpoint.id === endpointId ? session.mcpEndpoint.token : session.mcpToken}`
  if (!timingSafeEqualStr(authHeader, expectedToken)) {
    warnLog('MCP auth failed', { sessionId, hasAuth: !!authHeader })
    return c.json(jsonRpcError(undefined, -32000, 'Unauthorized'), 401)
  }

  // A session in its teardown window keeps answering only its own SessionEnd
  // hook relay; tool calls would target a CLI that is already exiting.
  if (session.teardown) {
    return c.json(jsonRpcError(undefined, -32000, `Session ${sessionId} is shutting down`), 409)
  }

  let body: JsonRpcRequest
  try {
    body = await c.req.json()
  } catch {
    return c.json(jsonRpcError(undefined, -32700, 'Parse error'), 400)
  }

  if (
    !record(body) ||
    body.jsonrpc !== '2.0' ||
    typeof body.method !== 'string' ||
    (body.id !== undefined && typeof body.id !== 'string' && typeof body.id !== 'number')
  )
    return c.json(jsonRpcError(undefined, -32600, 'Invalid request'), 400)
  const negotiated = modernRequest(body, (name) => c.req.header(name))
  const modern = negotiated.modern
  if (negotiated.error) return c.json({ jsonrpc: '2.0', id: body.id, error: negotiated.error }, 400)
  function jsonRpcResponse(id: string | number | undefined, result: unknown): unknown {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: modern
        ? {
            resultType: 'complete',
            ...record(result),
            _meta: {
              ...record(record(result)?._meta),
              'io.modelcontextprotocol/serverInfo': {
                name: 'open-claude-bridge-user-tools',
                version: '4.0.0',
              },
            },
          }
        : result,
    }
  }
  if (modern && body.id === undefined && !body.method.startsWith('notifications/'))
    return c.json(jsonRpcError(undefined, -32600, 'Request id required'), 400)
  const disconnected = new AbortController()
  const requestSignal = modern ? AbortSignal.any([c.req.raw.signal, disconnected.signal]) : undefined
  debugLog('MCP request', { sessionId, method: body.method, id: body.id })
  const reqStart = Date.now()

  const sid: string = sessionId
  // Helper: return JSON response with Mcp-Session-Id header (required by Streamable HTTP spec)
  function jsonResponse(data: unknown, status = 200, delivered?: () => Promise<void>): Response {
    const text = JSON.stringify(data)
    const res = c.newResponse(text, status as 200, { 'Content-Type': 'application/json' })
    if (!modern) res.headers.set('Mcp-Session-Id', sid)
    if (delivered)
      return new Response(
        deliveredByteStream(
          new ReadableStream<DeliveryFrame>({
            start(controller) {
              controller.enqueue({ bytes: new TextEncoder().encode(text), delivered })
              controller.close()
            },
          }),
        ),
        { status: res.status, headers: res.headers },
      )
    return res
  }

  /**
   * Return an SSE response that flushes headers immediately and streams the
   * final JSON-RPC response when `work()` settles. Use this for any handler
   * branch that may exceed CLI's hardcoded 60-second per-POST fetch timeout
   * (`wrapFetchWithTimeout` in `services/mcp/client.ts`). Without this,
   * `Bash`/`Grep`/`Glob` runs that exceed 60s die with "The operation timed
   * out" on the client because `fetch()` aborts before our `c.json()` can
   * write headers.
   *
   * Per the MCP Streamable HTTP spec, servers MAY respond to a POST with
   * `Content-Type: text/event-stream`, deliver the JSON-RPC response as a
   * `message` SSE event, and close the stream. CLI's
   * `StreamableHTTPClientTransport` parses this exactly the same way as a
   * plain JSON response from the caller's perspective.
   */
  function sseStreamResponse(
    jsonRpcId: string | number | null,
    work: () => Promise<unknown>,
    abortOnDisconnect = false,
    delivered?: () => Promise<void>,
  ): Response {
    const encoder = new TextEncoder()
    // 25s < CLI's 60s fetch timeout, and well under any commonly seen corp
    // proxy idle-drop window. Spec-allowed `:`-comment lines are ignored by
    // SDK SSE parser but force a chunk on the wire.
    const HEARTBEAT_MS = 25_000

    // Hoisted so cancel() (client disconnect) can stop the keepalive too.
    let closed = false
    let heartbeat: ReturnType<typeof setInterval> | null = null
    const clearHeartbeat = (): void => {
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = null
      }
    }

    const stream = new ReadableStream<DeliveryFrame>({
      async start(controller) {
        const safeEnqueue = (bytes: Uint8Array, onDelivered?: () => Promise<void>): boolean => {
          if (closed) return false
          // A throw here means the consumer went away between our writes —
          // mark closed AND kill the keepalive so it doesn't fire uselessly for
          // the rest of a long (up-to-30-min) tool run.
          try {
            controller.enqueue({ bytes, delivered: onDelivered })
            return true
          } catch {
            closed = true
            clearHeartbeat()
            return false
          }
        }
        const safeClose = (): void => {
          if (closed) return
          closed = true
          try {
            controller.close()
          } catch {
            /* ignore */
          }
        }

        // Force headers + first byte onto the wire immediately so the
        // client's fetch() promise resolves and any per-fetch timeout
        // (CLI's 60s wrapper) is cleared.
        safeEnqueue(encoder.encode(': open\n\n'))

        heartbeat = setInterval(() => safeEnqueue(encoder.encode(': keepalive\n\n')), HEARTBEAT_MS)

        try {
          const payload = await work()
          const line = `event: message\ndata: ${JSON.stringify(payload)}\n\n`
          safeEnqueue(encoder.encode(line), delivered)
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          warnLog('SSE stream handler error', { sessionId, error: errMsg })
          const errPayload = jsonRpcError(jsonRpcId ?? undefined, -32603, errMsg)
          const line = `event: message\ndata: ${JSON.stringify(errPayload)}\n\n`
          safeEnqueue(encoder.encode(line))
        } finally {
          clearHeartbeat()
          safeClose()
        }
      },
      cancel() {
        // The CLI aborted / disconnected the fetch. Stop the keepalive so it
        // doesn't tick into a dead stream for the rest of a long tool run. We
        // deliberately DON'T tear anything else down: work() runs to completion
        // on the client and its result is discarded (safeEnqueue no-ops once
        // closed). Destroying the pipe here is what historically resurrected the
        // <synthetic> resume bug.
        closed = true
        clearHeartbeat()
        if (modern || abortOnDisconnect) disconnected.abort()
      },
    })

    return new Response(deliveredByteStream(stream), {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no', // disable nginx/proxy buffering if present
        ...(!modern ? { 'Mcp-Session-Id': sid } : {}),
      },
    })
  }

  async function beforeTool(hooks: NonNullable<ReturnType<typeof codexToolCall>>) {
    const stopped = new AbortController()
    const untrack = trackForegroundCall(sid, body.id, () => stopped.abort())
    try {
      const reason = await hooks.before()
      if (reason) return reason
      if (stopped.signal.aborted || c.req.raw.signal.aborted || session?.teardown)
        return 'Tool cancelled before execution.'
    } finally {
      untrack()
    }
  }

  // MCP resources and prompts have their own wire methods although Codex
  // exposes resource reads as tools. Guard them before reaching the host too.
  async function readClientData(name: string, wire: string, input: Record<string, unknown>) {
    const hooks = codexToolCall(session!, name, input)
    const denied = hooks && (await beforeTool(hooks))
    if (denied) throw new Error(denied)
    let result: unknown
    try {
      result = await sendMcpCall(sid, wire, input, requestSignal)
    } catch (error) {
      if (hooks) {
        const failure = hookToolError('Client MCP request failed')
        if ((await hooks.after(failure)) !== failure)
          throw new Error('Hook withheld the client MCP error.', { cause: error })
      }
      throw error
    }
    if (hooks && (await hooks.after(result)) !== result) throw new Error('Hook withheld the client MCP result.')
    return result
  }

  switch (body.method) {
    case 'server/discover': {
      session.mcpInitialized = true
      session.gatewayInstructions = mcpInstructions(supportsTasks(body.params), session.host)
      logMcpRequest(session, body.method, 'ok', undefined, Date.now() - reqStart)
      return jsonResponse(
        jsonRpcResponse(body.id, {
          supportedVersions: [MODERN_MCP],
          capabilities: {
            tools: { listChanged: true },
            resources: {},
            prompts: {},
            extensions: { [TASK_EXTENSION]: {} },
          },
          instructions: session.gatewayInstructions,
        }),
      )
    }
    case 'tasks/get':
    case 'tasks/cancel':
    case 'tasks/update': {
      if (!modern) return jsonResponse(jsonRpcError(body.id, -32601, 'Tasks require MCP 2026-07-28'), 400)
      const params = record(body.params)
      const id = params?.taskId
      if (typeof id !== 'string' || id.length > 128 || !/^[!-~]+$/.test(id) || !session.mcpEndpoint)
        return jsonResponse(jsonRpcError(body.id, -32602, 'Invalid taskId'), 400)
      const owner = session.mcpEndpoint.id
      try {
        const task = body.method === 'tasks/cancel' ? await cancelMcpTask(session, id) : await mcpTasks.get(owner, id)
        if (task && body.method === 'tasks/cancel') notifyMcpTask(session.id, task)
        if (!task) return jsonResponse(jsonRpcError(body.id, -32602, 'Unknown task'), 400)
        if (body.method === 'tasks/update' && !record(params?.inputResponses))
          return jsonResponse(jsonRpcError(body.id, -32602, 'Invalid inputResponses'), 400)
        return jsonResponse(
          jsonRpcResponse(body.id, body.method === 'tasks/get' ? taskView(task) : {}),
          200,
          body.method === 'tasks/get' && !taskPending(task) ? () => mcpTasks.issue(owner, id) : undefined,
        )
      } catch {
        return jsonResponse(jsonRpcError(body.id, -32603, 'Task persistence unavailable'), 503)
      }
    }
    case 'subscriptions/listen': {
      if (!modern || body.id === undefined)
        return jsonResponse(jsonRpcError(body.id, -32602, 'Modern subscription request required'), 400)
      const notifications = record(record(body.params)?.notifications)
      const ids = notifications?.taskIds ?? []
      if (!Array.isArray(ids) || ids.length > 64 || ids.some((id) => typeof id !== 'string' || id.length > 128))
        return jsonResponse(jsonRpcError(body.id, -32602, 'Invalid task subscription'), 400)
      try {
        const tasks = []
        if (session.mcpEndpoint)
          for (const id of ids) {
            const task = await mcpTasks.get(session.mcpEndpoint.id, id)
            if (task) tasks.push(task)
          }
        const response = openToolNotificationStream(sessionId, () => !!getSession(sessionId), c.req.raw.signal, {
          id: body.id,
          toolsListChanged: notifications?.toolsListChanged === true,
          taskIds: tasks.map((task) => task.taskId),
        })
        for (const task of tasks) notifyMcpTask(sessionId, task)
        return response
      } catch {
        return jsonResponse(jsonRpcError(body.id, -32603, 'Task persistence unavailable'), 503)
      }
    }

    case 'initialize': {
      // Read client's requested protocol version
      const params = body.params as { protocolVersion?: string } | undefined
      const clientVersion = params?.protocolVersion || '2024-11-05'

      session.mcpInitialized = true
      session.gatewayInstructions = mcpInstructions(supportsTasks(body.params), session.host)
      logMcpRequest(session, 'initialize', 'ok', undefined, Date.now() - reqStart)

      // Notify dashboard that MCP is now initialized
      eventBus.emit('session:updated', {
        sessionId,
        mcpCallCount: session.mcpCallCount,
        mcpInitialized: true,
        mcpLastError: session.mcpLastError,
        lastActivityAt: session.lastActivityAt.toISOString(),
      })

      return jsonResponse(
        jsonRpcResponse(body.id, {
          protocolVersion: clientVersion,
          capabilities: {
            // listChanged: the extension's snapshot pushes are announced on the
            // GET SSE stream (mcp-tool-notify.ts). Resources/prompts have no
            // change producer, so they deliberately do not claim it.
            tools: { listChanged: true },
            resources: {},
            prompts: {},
            elicitation: {},
          },
          serverInfo: {
            name: 'open-claude-bridge-user-tools',
            version: '4.0.0',
          },
          instructions: session.gatewayInstructions,
        }),
      )
    }

    case 'notifications/initialized':
    case 'notifications/cancelled': {
      // The CLI gave up on a request (user interrupt, its own timeout): stop the
      // tool call that request is still waiting on (INC-2026-0096).
      if (body.method === 'notifications/cancelled') {
        const cancelledId = record(body.params)?.requestId
        if (typeof cancelledId === 'string' || typeof cancelledId === 'number') {
          const stopped = cancelForegroundCalls(session.id, cancelledId)
          debugLog('MCP request cancelled by CLI', { sessionId, requestId: cancelledId, stopped })
        }
      }
      logMcpRequest(session, body.method, 'ok')
      // Notifications have no id — return 202 Accepted per MCP Streamable HTTP spec
      return new Response(null, {
        status: 202,
        headers: { 'Mcp-Session-Id': sessionId },
      })
    }

    case 'tools/list': {
      // Built-in MCP_TOOLS, the server-side project session tools
      // (INC-2026-0072) and any external tools registered via WS.
      const catalog = sessionToolCatalog(session)
      const { builtinTools, externalTools } = catalog
      const toolList = catalog.tools.map((tool) => withResultSize(advertisedTool(tool)))
      observeMcpCatalog(session, toolList)

      logMcpRequest(session, 'tools/list', 'ok', undefined, Date.now() - reqStart)
      noteMcpToolsListed(session)
      debugLog('tools/list response', {
        builtinCount: builtinTools.length,
        externalCount: externalTools.length,
        total: toolList.length,
      })
      return jsonResponse(
        jsonRpcResponse(body.id, {
          tools: toolList,
        }),
      )
    }

    case 'tools/call': {
      // The CLI records the tool_use in its transcript before calling the tool.
      session.jsonlWatcher?.poke?.()
      const params = body.params as { name?: string; arguments?: Record<string, unknown> } | undefined
      const toolName = params?.name
      if (params?.arguments !== undefined && !record(params.arguments))
        return jsonResponse(jsonRpcError(body.id, -32602, 'Tool arguments must be an object'), 400)
      const toolInput = params?.arguments ?? {}

      if (!toolName) {
        logMcpRequest(session, 'tools/call', 'error', 'Missing tool name')
        return jsonResponse(jsonRpcError(body.id, -32602, 'Missing tool name'), 400)
      }

      const serverTool = isProjectSessionTool(toolName) && projectSessionToolsEnabled()
      const driver = engineDriver(engineOrLegacy(session.engine))
      if (driver.planModeGateway && GATEWAY_PLAN_TOOLS.some((tool) => tool.name === toolName)) {
        return sseStreamResponse(
          body.id ?? null,
          async () => {
            const interrupted = new AbortController()
            const release = trackForegroundCall(session.id, body.id, () => interrupted.abort(new McpCallInterrupted()))
            try {
              const result = await runPlanModeTool(
                session,
                driver,
                toolName,
                toolInput,
                AbortSignal.any([c.req.raw.signal, disconnected.signal, interrupted.signal]),
              )
              observeMcpCall(session, toolName)
              logMcpRequest(session, `tools/call:${toolName}`, result.isError ? 'error' : 'ok')
              return jsonRpcResponse(body.id, result)
            } finally {
              release()
            }
          },
          true,
        )
      }
      // A built-in tool the client host did not declare is never forwarded: the
      // host has no executor for it, so the call ends here with the reason.
      if (session.host && isUndeclaredBuiltin(session.host, toolName)) {
        const message = undeclaredToolMessage(session.host, toolName)
        logMcpRequest(session, `tools/call:${toolName}`, 'error', message)
        return jsonResponse(jsonRpcError(body.id, -32602, message), 400)
      }

      // Check tool exists in built-in tools OR registered external tools
      const skillCatalog = toolName === WORKSPACE_SKILLS_TOOL.name
      const isBuiltin = skillCatalog
        ? hasWorkspaceSkills(session.engine, session.host)
        : MCP_TOOLS.some((t) => t.name === toolName)
      const isExternal = !skillCatalog && session.registeredTools.some((t) => t.name === toolName)
      if (!isBuiltin && !isExternal && !serverTool) {
        logMcpRequest(session, `tools/call:${toolName}`, 'error', `Unknown tool: ${toolName}`)
        return jsonResponse(
          jsonRpcError(
            body.id,
            -32602,
            `Unknown tool: ${toolName}. Call only tools declared by tools/list; the engine's native agent tools are not served by this Bridge MCP server (use project_session_subagents for Bridge subagents).`,
          ),
          400,
        )
      }

      const hooks = codexToolCall(session, toolName, toolInput)
      const denied = hooks && (await beforeTool(hooks))
      if (denied) return jsonResponse(jsonRpcResponse(body.id, hookToolError(denied)))
      const finish = async (result: unknown, onUnmodified?: () => void) => {
        const output = hooks ? await hooks.after(result) : result
        if (output === result) onUnmodified?.()
        return jsonRpcResponse(body.id, output)
      }

      // Project session tools read Bridge-side transcripts, so they run here and
      // never reach the client host. Same SSE envelope and size cap as forwarded
      // tools; scope comes from the authenticated session, not the arguments.
      if (serverTool) {
        observeMcpCall(session, toolName)
        return sseStreamResponse(body.id ?? null, async () => {
          const result = await runForSession(session, toolName, toolInput)
          logMcpRequest(
            session,
            `tools/call:${toolName}`,
            result.isError ? 'error' : 'ok',
            result.isError ? result.content[0]?.text : undefined,
            Date.now() - reqStart,
            false,
          )
          return await finish(truncateMcpResult(result as unknown as Record<string, unknown>, toolName))
        })
      }

      observeMcpCall(session, toolName)

      // BashOutput/KillShell naming a background MCP task: the task lives here.
      let shellOutcome: TaskRecord | undefined
      const taskShell = await runTaskShellTool(session, toolName, toolInput, {
        get: (owner, id) => mcpTasks.get(owner, id),
        cancel: cancelMcpTask,
        outcome: (task) => {
          shellOutcome = task
        },
      })
      if (taskShell) {
        logMcpRequest(
          session,
          `tools/call:${toolName}`,
          taskShell.isError ? 'error' : 'ok',
          undefined,
          Date.now() - reqStart,
          false,
        )
        const original = { ...taskShell }
        const result = truncateMcpResult(original, toolName)
        let complete = false
        const response = await finish(result, () => {
          complete = result === original
        })
        return jsonResponse(
          response,
          200,
          shellOutcome && complete ? () => mcpTasks.issue(shellOutcome!.owner, shellOutcome!.taskId) : undefined,
        )
      }

      if (
        modern &&
        !hooks?.mustFinishInline &&
        supportsTasks(body.params) &&
        ['Bash', 'PowerShell'].includes(toolName)
      ) {
        const rejectAdmission = (error: unknown): Response => {
          const known = error instanceof TaskAdmissionError
          const reason = known
            ? error.reason
            : error instanceof TaskPersistenceQueueError
              ? 'persistence_queue'
              : 'persistence_unavailable'
          warnLog('MCP task admission refused', { sessionId, reason })
          return jsonResponse(
            jsonRpcError(
              body.id,
              known && reason === 'input_bytes' ? -32602 : -32000,
              known
                ? `Task admission refused (${reason}); command was not started. Existing tasks remain available until expiry.`
                : 'Task persistence unavailable; execution is not confirmed. Inspect the command outcome before retrying.',
              { reason, executionStarted: known ? false : 'unknown' },
            ),
            known && reason === 'input_bytes' ? 400 : 503,
          )
        }
        let handle: Record<string, unknown> | undefined
        try {
          // Admission must survive a restart even while the caller waits inline.
          handle = await createMcpTask(session, toolName, toolInput)
        } catch (error) {
          return rejectAdmission(error)
        }
        if (handle) {
          if (toolInput.run_in_background === true) return jsonResponse(await finish(handle))
          traceStart(String(handle.taskId), reqStart)
          // The task keeps the run durable, but a command that finishes within the
          // grace window answers inline: returning a handle for every short command
          // makes the CLI background it and the agent wait on a notification.
          let directOutcome: TaskRecord | undefined
          return sseStreamResponse(
            body.id ?? null,
            async () => {
              const owner = session.mcpEndpoint!.id
              const taskId = String(handle!.taskId)
              // An interrupt stops the command instead of leaving it as a
              // background task nobody asked for (INC-2026-0096).
              const interrupted = new AbortController()
              let stopping: ReturnType<typeof requestTaskCancellation> | undefined
              const release = trackForegroundCall(session.id, body.id, () => {
                stopping = requestTaskCancellation(session, taskId)
                interrupted.abort(new McpCallInterrupted())
              })
              try {
                let task: TaskRecord | undefined
                let cancellation: Awaited<NonNullable<typeof stopping>> | undefined
                try {
                  task = await awaitMcpTask(
                    owner,
                    taskId,
                    TASK_LIMITS.foregroundGraceMs,
                    requestSignal ? AbortSignal.any([requestSignal, interrupted.signal]) : interrupted.signal,
                  )
                  // Cancellation and promotion can both race an executor's result.
                  // Finish those writes, then inspect their actual committed state.
                  if (task?.status === 'working')
                    task = await mcpTasks.persist(owner, taskId, (record) => {
                      record.background = true
                    })
                  cancellation = stopping ? await stopping : undefined
                  if (cancellation) task = await mcpTasks.get(owner, taskId)
                } catch (error) {
                  // A Stop is answered by its own outcome, tied to the task, even
                  // when the store refuses to show the record (an overloaded queue).
                  if (!stopping) throw error
                  cancellation = await stopping
                  task = undefined
                }
                if (task?.status === 'completed' && task.result) {
                  const result = truncateMcpResult(task.result, toolName)
                  const response = await finish(result, () => {
                    if (result === task!.result) directOutcome = task
                  })
                  logMcpRequest(
                    session,
                    `tools/call:${toolName}`,
                    'ok',
                    undefined,
                    Date.now() - reqStart,
                    false,
                    traceEnd(taskId),
                  )
                  return response
                }
                if (task?.status === 'failed' && task.error) {
                  directOutcome = task
                  return jsonRpcError(body.id, task.error.code, task.error.message)
                }
                const result = {
                  ...(task ? taskView(task) : handle),
                  resultType: 'task',
                  ...(cancellation ? { content: cancellation.content, isError: cancellation.isError } : {}),
                }
                const response = await finish(result, () => {
                  if (task && !taskPending(task)) directOutcome = task
                })
                return response
              } finally {
                traceEnd(taskId)
                release()
              }
            },
            false,
            async () => {
              if (directOutcome) await mcpTasks.issue(directOutcome.owner, directOutcome.taskId, true)
            },
          )
        }
      }

      // Stream the response as SSE so the headers reach the CLI within
      // milliseconds. Without this, CLI's `wrapFetchWithTimeout` (60s hard
      // ceiling, hardcoded in services/mcp/client.ts) aborts the fetch for
      // any tool that takes longer than 60s — Bash/Grep/Glob runs that
      // legitimately take minutes show up as "The operation timed out" on
      // the client, even though our bridge happily finishes the work.
      return sseStreamResponse(body.id ?? null, async () => {
        // A user interrupt or the CLI's `notifications/cancelled` stops the call
        // on the client host; without it the command ran on (INC-2026-0096).
        const interrupted = new AbortController()
        const release = trackForegroundCall(session.id, body.id, () => interrupted.abort(new McpCallInterrupted()))
        const traceId = crypto.randomUUID()
        traceStart(traceId, reqStart)
        try {
          const result = await sendMcpCall(
            sessionId,
            toolName,
            toolInput,
            requestSignal ? AbortSignal.any([requestSignal, interrupted.signal]) : interrupted.signal,
            traceId,
          )
          const dur = Date.now() - reqStart
          logMcpRequest(session, `tools/call:${toolName}`, 'ok', undefined, dur, true, traceEnd(traceId))

          // If the client host returned a properly-formatted MCP result (with content array),
          // pass it through directly. This preserves image content blocks and other types.
          if (
            result &&
            typeof result === 'object' &&
            !Array.isArray(result) &&
            'content' in (result as Record<string, unknown>) &&
            Array.isArray((result as Record<string, unknown>).content)
          ) {
            return await finish(truncateMcpResult(result as Record<string, unknown>, toolName))
          }

          // Otherwise wrap raw result in text
          return await finish(
            truncateMcpResult(
              {
                content: [
                  {
                    type: 'text',
                    text: typeof result === 'string' ? result : JSON.stringify(result),
                  },
                ],
              },
              toolName,
            ),
          )
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          errorLog('MCP tool call failed', {
            sessionId,
            toolName,
            error: errMsg,
          })
          logMcpRequest(
            session,
            `tools/call:${toolName}`,
            'error',
            errMsg,
            Date.now() - reqStart,
            true,
            traceEnd(traceId),
          )

          // Return error as tool result (not JSON-RPC error) so Claude can see it
          return await finish({
            content: [{ type: 'text', text: `Error: ${errMsg}` }],
            isError: true,
          })
        } finally {
          release()
        }
      })
    }

    // -----------------------------------------------------------------
    // Elicitation — interactive user prompts (AskUserQuestion, ExitPlanMode)
    // -----------------------------------------------------------------
    case 'elicitation/create': {
      const params = body.params as
        | {
            message?: string
            requestedSchema?: Record<string, unknown>
          }
        | undefined

      const message = params?.message || ''
      const requestedSchema = params?.requestedSchema

      debugLog('Elicitation request', {
        sessionId,
        message: message.slice(0, 100),
      })

      const requestId = `elicit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      const ws = getSessionWs(sessionId)
      if (!ws) {
        // No socket at all for this session — nothing can ever show the widget.
        logMcpRequest(session, 'elicitation/create', 'ok', undefined, Date.now() - reqStart)
        return jsonResponse(jsonRpcResponse(body.id, { action: 'dismiss' }))
      }

      // ── Deferred flow ─────────────────────────────────────────────────
      // Respond to the CLI immediately so its internal MCP client doesn't
      // sit on an open HTTP connection that any layer (undici, proxy, etc.)
      // might abort after a few minutes. The real user answer is delivered
      // later via PTY stdin as the next user turn — CLI picks it up
      // naturally and the model reacts to it as a regular follow-up.
      //
      // Registered with `deferred: true` so `handleElicitationResponse`
      // knows to route the answer to PTY rather than a dead promise. Register
      // BEFORE sending — and keep it registered even if delivery fails now — so
      // a re-send on reattach can still find it (a momentary not-OPEN socket
      // during a reconnect must NOT silently lose the question, the old bug).
      session.pendingElicitations.set(requestId, {
        resolve: () => {
          /* unused in deferred flow */
        },
        reject: () => {
          /* unused in deferred flow */
        },
        toolName: 'elicitation',
        message,
        requestedSchema,
        createdAt: Date.now(),
        jsonRpcId: body.id,
        deferred: true,
      })

      // Guarded send (bufferedAmount cap + try/catch) — a raw ws.send on a racing
      // socket could silently fail and drop the widget while the pending stayed.
      sendToClient(ws, {
        type: 'elicitation:request',
        requestId,
        toolName: 'elicitation',
        message,
        requestedSchema,
      })
      eventBus.emit('elicitation:pending', { sessionId, requestId, message })
      // The engine waits for the user's answer: Notification (elicitation_dialog).
      void runObservedLifecycle(session, { event: 'Notification', notificationType: 'elicitation_dialog', message })

      logMcpRequest(session, 'elicitation/create', 'ok', undefined, Date.now() - reqStart)
      return jsonResponse(
        jsonRpcResponse(body.id, {
          action: 'accept',
          content: {
            _deferred: true,
            note: 'User is still answering the interactive question. Do not act yet — their reply will arrive as the next user message.',
          },
        }),
      )
    }

    case 'resources/list': {
      logMcpRequest(session, 'resources/list', 'ok')
      return jsonResponse(
        jsonRpcResponse(body.id, {
          resources: session.registeredResources.map(({ uri, name, description, mimeType }) => ({
            uri,
            name,
            description,
            mimeType,
          })),
        }),
      )
    }

    case 'resources/templates/list': {
      logMcpRequest(session, 'resources/templates/list', 'ok')
      return jsonResponse(
        jsonRpcResponse(body.id, {
          resourceTemplates: session.registeredResourceTemplates.map(
            ({ uriTemplate, name, description, mimeType }) => ({
              uriTemplate,
              name,
              description,
              mimeType,
            }),
          ),
        }),
      )
    }

    case 'resources/read': {
      const params = body.params as { uri?: string } | undefined
      const resource = session.registeredResources.find((item) => item.uri === params?.uri)
      const template =
        !resource && typeof params?.uri === 'string'
          ? session.registeredResourceTemplates.find((item) => matchesResourceTemplate(item.uriTemplate, params.uri!))
          : undefined
      if (!resource && !template) {
        logMcpRequest(session, 'resources/read', 'error', 'resource not found')
        return jsonResponse(jsonRpcError(body.id, -32002, `Resource not found: ${params?.uri ?? '(no uri)'}`))
      }
      try {
        const result = await readClientData(
          'read_mcp_resource',
          '__bridge_mcp_resource_read',
          resource ? { uri: resource.uri } : { uri: params!.uri!, serverId: template!.serverId },
        )
        if (!result || typeof result !== 'object' || !Array.isArray((result as { contents?: unknown[] }).contents)) {
          throw new Error('External MCP server returned an invalid resources/read result')
        }
        logMcpRequest(session, 'resources/read', 'ok')
        return jsonResponse(jsonRpcResponse(body.id, result))
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logMcpRequest(session, 'resources/read', 'error', message)
        return jsonResponse(jsonRpcError(body.id, -32002, message))
      }
    }

    case 'prompts/list': {
      logMcpRequest(session, 'prompts/list', 'ok')
      return jsonResponse(
        jsonRpcResponse(body.id, {
          prompts: session.registeredPrompts.map(({ name, description, arguments: args }) => ({
            name,
            description,
            arguments: args,
          })),
        }),
      )
    }

    case 'prompts/get': {
      const params = body.params as { name?: string; arguments?: Record<string, unknown> } | undefined
      const prompt = session.registeredPrompts.find((item) => item.name === params?.name)
      if (!prompt)
        return jsonResponse(jsonRpcError(body.id, -32602, `Prompt not found: ${params?.name ?? '(no name)'}`))
      try {
        const result = await readClientData('prompts/get', '__bridge_mcp_prompt_get', {
          name: prompt.name,
          arguments: params?.arguments ?? {},
        })
        if (!result || typeof result !== 'object' || !Array.isArray((result as { messages?: unknown[] }).messages)) {
          throw new Error('External MCP server returned an invalid prompts/get result')
        }
        logMcpRequest(session, 'prompts/get', 'ok')
        return jsonResponse(jsonRpcResponse(body.id, result))
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logMcpRequest(session, 'prompts/get', 'error', message)
        return jsonResponse(jsonRpcError(body.id, -32603, message))
      }
    }

    default: {
      // Unknown notifications (no id) → 202
      if (body.id === undefined) {
        debugLog('Unknown MCP notification', { method: body.method })
        logMcpRequest(session, body.method, 'ok')
        return new Response(null, {
          status: 202,
          headers: { 'Mcp-Session-Id': sessionId },
        })
      }
      warnLog('Unknown MCP method', { method: body.method })
      logMcpRequest(session, body.method, 'error', `Method not found: ${body.method}`)
      return jsonResponse(jsonRpcError(body.id, -32601, `Method not found: ${body.method}`), modern ? 404 : 400)
    }
  }
}

/**
 * Handle MCP GET request — server→client SSE stream (Streamable HTTP spec).
 * Claude CLI opens it after `notifications/initialized`; Bridge uses it only
 * for `notifications/tools/list_changed`. Same per-session bearer as POST, no
 * stream for a missing/tearing-down session, and one stream per session.
 */
export function handleMcpGet(c: Context): Response {
  const sessionId = c.req.param('sessionId') ?? ''
  if (c.req.header('MCP-Protocol-Version') === MODERN_MCP) return new Response(null, { status: 405 })
  const accept = c.req.header('accept') ?? ''
  if (!accept.includes('text/event-stream')) {
    return new Response(null, {
      status: 405,
      statusText: 'Method Not Allowed',
      headers: { 'Mcp-Session-Id': sessionId },
    })
  }
  const session = sessionId ? (getSession(sessionId) ?? resolveMcpEndpoint(sessionId)) : undefined
  if (!session) {
    return c.json(jsonRpcError(undefined, -32000, `Session ${sessionId} not found`), 404)
  }
  if (
    !timingSafeEqualStr(
      c.req.header('authorization'),
      `Bearer ${session.mcpEndpoint?.id === sessionId ? session.mcpEndpoint.token : session.mcpToken}`,
    )
  ) {
    warnLog('MCP stream auth failed', { sessionId })
    return c.json(jsonRpcError(undefined, -32000, 'Unauthorized'), 401)
  }
  if (session.teardown) {
    return c.json(jsonRpcError(undefined, -32000, `Session ${sessionId} is shutting down`), 409)
  }
  return openToolNotificationStream(
    session.id,
    () => {
      const current = getSession(session.id)
      return current === session && !current.teardown
    },
    c.req.raw.signal,
  )
}

/**
 * Handle MCP DELETE request — session termination (Streamable HTTP spec).
 * Return 200 to acknowledge.
 */
export function handleMcpDelete(c: Context): Response {
  return new Response(null, { status: 200 })
}
