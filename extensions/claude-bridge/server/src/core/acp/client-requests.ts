// ============================================================================
// Requests an ACP agent sends to its client. Bridge runs tools on the user's
// machine through its own gateway, never on the server, so file and terminal
// operations are declared unsupported at initialize and refused if an agent
// asks anyway. `AcpClientHost` is where the gateway plugs in later: an
// operation it provides is declared and routed, nothing else changes.
//
// Permission requests go to a policy above the client. The default refuses:
// with no one to ask, a tool the agent wanted approval for does not run.
// ============================================================================

import { JsonRpcError, METHOD_NOT_FOUND } from '../codex/jsonrpc'
import type { AcpEvent } from './events'
import {
  ACP_CLIENT_METHODS,
  type ClientCapabilities,
  type PermissionOutcome,
  type RequestPermissionParams,
  type RequestPermissionResponse,
} from './protocol'

export const INVALID_PARAMS = -32602

export interface AcpClientHost {
  readTextFile?(params: { sessionId: string; path: string; line?: number; limit?: number }): Promise<{
    content: string
  }>
  writeTextFile?(params: { sessionId: string; path: string; content: string }): Promise<void>
}

/** Decides a permission request. `signal` aborts when the turn is cancelled or
 *  the agent goes away; the client then answers `cancelled` itself. */
export type AcpPermissionPolicy = (request: RequestPermissionParams, signal: AbortSignal) => Promise<PermissionOutcome>

/** With no one to ask: pick the agent's own reject option, else cancel. */
export const refusePermission: AcpPermissionPolicy = async (request) => {
  const reject =
    request.options.find((option) => option.kind === 'reject_once') ??
    request.options.find((option) => option.kind === 'reject_always')
  return reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' }
}

export function clientCapabilities(host: AcpClientHost | undefined): ClientCapabilities {
  return {
    fs: { readTextFile: Boolean(host?.readTextFile), writeTextFile: Boolean(host?.writeTextFile) },
    terminal: false,
  }
}

export interface ClientRequestContext {
  host: AcpClientHost | undefined
  policy: AcpPermissionPolicy
  /** Aborts when the session's turn is cancelled or the connection closes. */
  turnSignal(sessionId: string): AbortSignal
  emit(event: AcpEvent): void
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new JsonRpcError(INVALID_PARAMS, 'params must be an object')
  }
  return value as Record<string, unknown>
}

function permissionParams(raw: unknown): RequestPermissionParams {
  const params = record(raw)
  const toolCall = record(params.toolCall)
  if (
    typeof params.sessionId !== 'string' ||
    typeof toolCall.toolCallId !== 'string' ||
    !Array.isArray(params.options)
  ) {
    throw new JsonRpcError(INVALID_PARAMS, 'session/request_permission needs sessionId, toolCall.toolCallId, options')
  }
  return params as unknown as RequestPermissionParams
}

async function decide(ctx: ClientRequestContext, request: RequestPermissionParams): Promise<PermissionOutcome> {
  const signal = ctx.turnSignal(request.sessionId)
  if (signal.aborted) return { outcome: 'cancelled' }
  const cancelled = new Promise<PermissionOutcome>((resolve) =>
    signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), { once: true }),
  )
  let outcome: PermissionOutcome
  try {
    outcome = await Promise.race([ctx.policy(request, signal), cancelled])
  } catch {
    // A failing policy must not approve anything.
    outcome = { outcome: 'cancelled' }
  }
  if (outcome.outcome === 'selected') {
    // A policy may only pick one of the options the agent offered.
    const chosen = outcome.optionId
    if (!request.options.some((option) => option.optionId === chosen)) outcome = { outcome: 'cancelled' }
  }
  return outcome
}

export function createClientRequestHandler(ctx: ClientRequestContext) {
  return async (method: string, raw: unknown): Promise<unknown> => {
    switch (method) {
      case ACP_CLIENT_METHODS.requestPermission: {
        const request = permissionParams(raw)
        const { toolCallId } = request.toolCall
        ctx.emit({
          kind: 'permission.requested',
          sessionId: request.sessionId,
          toolCallId,
          options: request.options,
          toolCall: request.toolCall,
        })
        const outcome = await decide(ctx, request)
        ctx.emit({ kind: 'permission.resolved', sessionId: request.sessionId, toolCallId, outcome })
        return { outcome } satisfies RequestPermissionResponse
      }
      case ACP_CLIENT_METHODS.fsReadTextFile: {
        const host = ctx.host
        if (!host?.readTextFile) break
        return await host.readTextFile(record(raw) as Parameters<NonNullable<AcpClientHost['readTextFile']>>[0])
      }
      case ACP_CLIENT_METHODS.fsWriteTextFile: {
        const host = ctx.host
        if (!host?.writeTextFile) break
        await host.writeTextFile(record(raw) as Parameters<NonNullable<AcpClientHost['writeTextFile']>>[0])
        return {}
      }
    }
    throw new JsonRpcError(METHOD_NOT_FOUND, `${method} is not supported by this client`)
  }
}
