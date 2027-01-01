import type { McpServerState, TransportContext } from './context'
import type { McpBody, McpReply } from './stateless'
import { awaitMcpReply } from './request-deadline'
import { isRecord } from '@kamin/bridge-contracts/is-record'

export const MAX_INPUT_ROUNDS = 8

/** The event stream of a stateless request closed before its reply: the request is lost. */
export class McpStreamLostError extends Error {
  override readonly name = 'McpStreamLostError'
}

export function record(value: unknown): Record<string, any> | undefined {
  return isRecord(value) ? (value as Record<string, any>) : undefined
}

/** Whether a lost request may be sent again: anything but a tool call, and a
 *  tool call only when the tool says it is read-only or idempotent. */
function reissuable(state: McpServerState, body: McpBody): boolean {
  if (body.method !== 'tools/call') return true
  const annotations = record(record(state.toolSchemas.get(record(body.params)?.name))?.annotations)
  return annotations?.readOnlyHint === true || annotations?.idempotentHint === true
}

/** The same request under a new id (its progress token follows the id). */
function retryBody(state: McpServerState, body: McpBody, params: Record<string, unknown>): McpBody {
  const id = state.nextRequestId++
  const meta = record(params._meta)
  return { ...body, id, params: meta && 'progressToken' in meta ? { ...params, _meta: { ...meta, progressToken: id } } : params }
}

/** A form key belongs to a single input round. Use a local request id
 * for the shared dialog registry, and the original key only on the wire.
 * A disconnect settles the same pending request as a caller cancellation. */
async function answerInputs(ctx: TransportContext, id: string, state: McpServerState, requests: unknown) {
  const answers: Record<string, unknown> = Object.create(null)
  for (const [key, request] of Object.entries(record(requests) ?? {})) {
    const input = record(request)
    if (typeof input?.method !== 'string') throw new Error('Invalid MCP input request')
    const local = state.nextRequestId++
    const message = { jsonrpc: '2.0', id: 'input:' + local, method: input.method, params: input.params }
    const signal = ctx.shutdownSignal
    const answer = awaitMcpReply<McpReply>(state, local, { method: 'tools/call', signal })
    const pending = state.pendingRequests.get(local)
    if (pending) {
      try {
        ctx.handleServerMessage(id, message, pending.resolve, signal)
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const reply = await answer
    if (reply.error) throw new Error('MCP input request "' + key + '" (' + input.method + ') failed: ' + reply.error.message)
    answers[key] = reply.result
  }
  return answers
}

export async function rounds(
  ctx: TransportContext,
  state: McpServerState,
  body: McpBody,
  send: (body: McpBody) => Promise<McpReply>,
): Promise<McpReply> {
  const base = { ...record(body.params) }
  let reply: McpReply
  try {
    reply = await send(body)
  } catch (error) {
    if (!(error instanceof McpStreamLostError) || !reissuable(state, body)) throw error
    reply = await send(retryBody(state, body, base))
  }
  for (let round = 0; reply.result?.resultType === 'input_required'; round++) {
    if (round >= MAX_INPUT_ROUNDS) throw new Error(`MCP server "${state.config.name}" asked for input more than ${MAX_INPUT_ROUNDS} times`)
    const { inputRequests, requestState } = reply.result
    const serverId = [...ctx.servers].find(([, candidate]) => candidate === state)?.[0]
    const params: Record<string, unknown> = { ...base }
    if (!serverId) throw new Error('Server disconnected')
    if (inputRequests !== undefined) params.inputResponses = await answerInputs(ctx, serverId, state, inputRequests)
    if (requestState !== undefined) params.requestState = requestState
    reply = await send(retryBody(state, body, params))
  }
  const type = reply.result?.resultType
  if (type !== undefined && type !== 'complete') {
    throw new Error(`MCP server "${state.config.name}" answered result type "${String(type)}", which this client does not handle`)
  }
  return reply
}