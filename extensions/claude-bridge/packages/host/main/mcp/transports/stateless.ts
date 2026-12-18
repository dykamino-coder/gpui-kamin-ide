// The stateless MCP revision (2026-07-28): no handshake; every request names its
// revision, the client's capabilities and identity in `_meta`, and on Streamable
// HTTP repeats them in headers. A client of both eras first probes
// `server/discover`; a server that does not answer it as a stateless server gets
// the `initialize` handshake (handshake.ts). A server that needs input answers
// `input_required`; the request is retried with the answers (MRTR).
// https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning#backward-compatibility-with-initialization-based-versions
// https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr
import {
  MCP_CLIENT_STATELESS_OFFER,
  isMcpStatelessRevision,
  pickMcpStatelessRevision,
} from '@kamin/bridge-contracts/mcp-revisions'
import type { McpServerState, TransportContext } from './context'
import { MCP_CLIENT_CAPABILITIES, MCP_CLIENT_INFO, McpRevisionError, acceptInitialize, initializeRequest } from './handshake'

const META = 'io.modelcontextprotocol/'
/** Errors only a stateless server sends: header mismatch, missing client
 *  capability, unsupported protocol version. Any other answer to the probe
 *  means a handshake-era server. */
const STATELESS_ERRORS = new Set([-32020, -32021, -32022])
/** How long a stdio server may stay silent on the probe before it is read as handshake-only. */
export const DISCOVER_PROBE_MS = 5000
/** Rounds of input one request may ask for before the client gives up. */
export const MAX_INPUT_ROUNDS = 8

export type McpReply = { result?: any; error?: { code: number; message: string; data?: any } }
export type McpBody = Record<string, unknown> & { method?: unknown; params?: unknown; id?: unknown }

/** The event stream of a stateless request closed before its reply: the request is lost. */
export class McpStreamLostError extends Error {
  override readonly name = 'McpStreamLostError'
}

function record(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : undefined
}

export function isStateless(state: McpServerState | undefined): boolean {
  return isMcpStatelessRevision(state?.protocolVersion)
}

/** A stateless request (or notification) with the revision, capabilities and client in `_meta`. */
export function statelessBody<T extends McpBody>(state: McpServerState, body: T): T {
  if (!isStateless(state) || typeof body.method !== 'string') return body
  const params = record(body.params) ?? {}
  const meta = {
    ...record(params._meta),
    [`${META}protocolVersion`]: state.protocolVersion,
    [`${META}clientCapabilities`]: MCP_CLIENT_CAPABILITIES,
    [`${META}clientInfo`]: MCP_CLIENT_INFO,
  }
  return { ...body, params: { ...params, _meta: meta } }
}

/** A header value as sent: plain when it is safe visible ASCII, else the base64 sentinel form. */
export function mcpHeaderValue(value: string): string {
  const plain = /^[\x21-\x7e](?:[\x20-\x7e\t]*[\x21-\x7e])?$/.test(value) && !(value.startsWith('=?base64?') && value.endsWith('?='))
  return plain ? value : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

/** The arguments a tool's input schema mirrors into `Mcp-Param-{Name}` headers
 *  (`x-mcp-header`), or why the definition is invalid. */
export function mirroredParams(schema: unknown): { params: Array<[string, string[]]> } | { error: string } {
  const params: Array<[string, string[]]> = []
  const seen = new Set<string>()
  const walk = (node: Record<string, any> | undefined, path: string[]): string | undefined => {
    for (const [key, property] of Object.entries(record(node?.properties) ?? {})) {
      const prop = record(property)
      const name = prop?.['x-mcp-header']
      if (name !== undefined) {
        if (typeof name !== 'string' || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) return `x-mcp-header of "${key}" is not a header name`
        if (seen.has(name.toLowerCase())) return `x-mcp-header "${name}" is repeated`
        if (!['string', 'integer', 'boolean'].includes(prop?.type)) return `x-mcp-header "${name}" is on a ${String(prop?.type ?? 'untyped')} property`
        seen.add(name.toLowerCase())
        params.push([name, [...path, key]])
      }
      const nested = walk(prop, [...path, key])
      if (nested) return nested
    }
    return undefined
  }
  const error = walk(record(schema), [])
  if (error) return { error }
  // Every annotation must be reachable through `properties` alone.
  const total = (JSON.stringify(schema ?? null).match(/"x-mcp-header":/g) ?? []).length
  return total === params.length ? { params } : { error: 'x-mcp-header is on a property not reachable through properties' }
}

/** Streamable HTTP headers of a stateless request: its revision, method, target
 *  name and the tool arguments the tool's schema mirrors. */
export function statelessHeaders(state: McpServerState, body: McpBody): Record<string, string> {
  const method = String(body.method)
  const params = record(body.params)
  const headers: Record<string, string> = { 'MCP-Protocol-Version': String(state.protocolVersion), 'Mcp-Method': method }
  const name = method === 'resources/read' ? params?.uri : method === 'tools/call' || method === 'prompts/get' ? params?.name : undefined
  if (typeof name === 'string') headers['Mcp-Name'] = mcpHeaderValue(name)
  const mirrored = method === 'tools/call' && typeof name === 'string' ? mirroredParams(state.toolSchemas.get(name)?.inputSchema) : undefined
  for (const [header, path] of mirrored && 'params' in mirrored ? mirrored.params : []) {
    const value = path.reduce<any>((node, key) => record(node)?.[key], params?.arguments)
    if (typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value)) {
      headers[`Mcp-Param-${header}`] = mcpHeaderValue(String(value))
    }
  }
  return headers
}

/** A stateless HTTP server's tool list without the definitions whose
 *  `x-mcp-header` annotations are invalid (the revision requires it). */
export function statelessTools<T extends { name: string; inputSchema?: unknown }>(ctx: TransportContext, id: string, tools: T[]): T[] {
  if (!isStateless(ctx.servers.get(id))) return tools
  return tools.filter((tool) => {
    const mirrored = mirroredParams(tool.inputSchema)
    if ('params' in mirrored) return true
    ctx.appendLog(id, 'warn', `[http] tool "${tool.name}" left out: ${mirrored.error}`)
    return false
  })
}

/** Probes `server/discover` under the newest stateless revision. True: the
 *  server is stateless and the revision is agreed. False: use `initialize`
 *  (a handshake-era server; remembered for this connection). A stateless
 *  server with no revision in common is a shown McpRevisionError.
 *  `probeFailure` reads a request that failed: 'answer' is a server's own
 *  non-stateless answer (remembered), 'unsure' one that may be passing (a closed
 *  stream, an unreadable body; initialize this time only), false a failure
 *  initialize would meet too (thrown). */
export async function discoverStateless(
  ctx: TransportContext,
  id: string,
  transport: 'http' | 'stdio',
  send: (body: McpBody) => Promise<McpReply | undefined>,
  probeFailure: (error: unknown) => 'answer' | 'unsure' | false,
): Promise<boolean> {
  const state = ctx.servers.get(id)!
  const c = state.config
  const connection = JSON.stringify([c.type, c.url, c.command, c.args])
  if (state.mcpHandshakeOnly === connection) return false
  const handshake = (why: string, remember = true) => {
    state.protocolVersion = undefined
    if (remember) state.mcpHandshakeOnly = connection
    ctx.appendLog(id, 'info', `[${transport}] server/discover: ${why}; using initialize`)
    return false
  }
  for (let offered = MCP_CLIENT_STATELESS_OFFER, round = 0; ; round++) {
    state.protocolVersion = offered
    ctx.appendLog(id, 'info', `[${transport}] → server/discover (protocol ${offered})`)
    let reply: McpReply | undefined
    try {
      reply = await send({ jsonrpc: '2.0', id: state.nextRequestId++, method: 'server/discover', params: {} })
    } catch (error) {
      state.protocolVersion = undefined
      const why = error instanceof Error ? error.message : String(error)
      const failure = probeFailure(error)
      if (failure) return handshake(why, failure === 'answer')
      // A stdio server that dies on the probe is handshake-only: the next connect skips it.
      if (transport === 'stdio') state.mcpHandshakeOnly = connection
      throw error
    }
    const error = reply?.error
    if (!reply) return handshake('no answer')
    if (error && !STATELESS_ERRORS.has(error.code)) return handshake(`error ${error.code} ${error.message}`)
    if (error && error.code !== -32022) {
      state.protocolVersion = undefined
      throw new Error(`MCP server "${c.name}" refused server/discover: ${error.message}`)
    }
    const supported = error ? record(error.data)?.supported : reply.result?.supportedVersions
    if (!error && !Array.isArray(supported)) return handshake('not a discover result')
    const picked = pickMcpStatelessRevision(c.name, supported, offered)
    if (!picked.ok) {
      if (picked.handshake) return handshake(`stateless revisions in common: none (server: ${picked.refusal.answered})`)
      state.protocolVersion = undefined
      state.revisionRefusal = picked.refusal
      state.permanentFailure = picked.refusal.message
      ctx.appendLog(id, 'error', `[${transport}] ${picked.refusal.message}`)
      throw new McpRevisionError(picked.refusal)
    }
    if (error || picked.revision !== offered) {
      if (round > 0) throw new Error(`MCP server "${c.name}" refused protocol ${picked.revision} it listed as supported`)
      offered = picked.revision
      continue
    }
    state.protocolVersion = picked.revision
    state.revisionRefusal = undefined
    state.capabilities = record(reply.result?.capabilities) ?? {}
    const info = record(record(reply.result?._meta)?.[`${META}serverInfo`]) ?? record(reply.result?.serverInfo)
    const server = info?.name ? `server "${info.name}" v${info.version ?? '?'}, ` : ''
    ctx.appendLog(id, 'info', `[${transport}] ← server/discover ok: ${server}protocol ${picked.revision} (stateless)`)
    return true
  }
}

/** stdio: the `server/discover` probe (a silent server is handshake-only after
 *  DISCOVER_PROBE_MS), else `initialize` and `notifications/initialized`. */
export async function openStdio(ctx: TransportContext, id: string, send: (message: McpBody) => void): Promise<void> {
  const state = ctx.servers.get(id)!
  const request = (body: McpBody, waitMs?: number) => new Promise<McpReply | undefined>((resolve, reject) => {
    const requestId = body.id as number
    const timer = waitMs ? setTimeout(() => { state.pendingRequests.delete(requestId); resolve(undefined) }, waitMs) : undefined
    state.pendingRequests.set(requestId, {
      resolve: (reply) => { clearTimeout(timer); resolve(reply as McpReply) },
      reject: (error) => { clearTimeout(timer); reject(error) },
      timer,
    })
    send(statelessBody(state, body))
  })
  if (await discoverStateless(ctx, id, 'stdio', (body) => request(body, DISCOVER_PROBE_MS), () => false)) return
  ctx.appendLog(id, 'info', '[stdio] → initialize')
  const init = await request(initializeRequest(state.nextRequestId++))
  if (init?.error) {
    ctx.appendLog(id, 'error', `[stdio] initialize error: ${init.error.message}`)
    throw new Error(init.error.message)
  }
  // The agreed revision and the server's capabilities, or a shown refusal.
  acceptInitialize(ctx, id, 'stdio', init?.result)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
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

/** Answers a server's input requests through the handlers of server requests
 *  (elicitation is asked the same way); a request it cannot answer fails the call. */
async function answerInputs(ctx: TransportContext, id: string, requests: unknown): Promise<Record<string, unknown>> {
  const answers: Record<string, unknown> = {}
  for (const [key, request] of Object.entries(record(requests) ?? {})) {
    answers[key] = await new Promise((resolve, reject) => {
      const signal = ctx.shutdownSignal
      const cancelled = () => reject(new Error('MCP request cancelled'))
      if (signal?.aborted) return cancelled()
      signal?.addEventListener('abort', cancelled, { once: true })
      const message = { jsonrpc: '2.0', id: `input:${key}`, method: record(request)?.method, params: record(request)?.params }
      ctx.handleServerMessage(id, message, (reply: any) => {
        signal?.removeEventListener('abort', cancelled)
        if (reply?.error) reject(new Error(`MCP input request "${key}" (${String(message.method)}) failed: ${reply.error.message}`))
        else resolve(reply?.result)
      }, signal)
    })
  }
  return answers
}

/** Runs one request to its final answer. Stateless only: `input_required` is
 *  answered and retried under a new id with the exact `requestState`; a stream
 *  lost before the reply is re-sent once when the request may be repeated. */
export function statelessRounds(
  ctx: TransportContext,
  state: McpServerState,
  body: McpBody,
  send: (body: McpBody) => Promise<McpReply>,
): Promise<McpReply> {
  // A handshake-era request or a notification is sent as it is, with no extra turn.
  return isStateless(state) && body.id !== undefined ? rounds(ctx, state, body, send) : send(body)
}

async function rounds(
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
    if (inputRequests !== undefined && serverId) params.inputResponses = await answerInputs(ctx, serverId, inputRequests)
    if (requestState !== undefined) params.requestState = requestState
    reply = await send(retryBody(state, body, params))
  }
  const type = reply.result?.resultType
  if (type !== undefined && type !== 'complete') {
    throw new Error(`MCP server "${state.config.name}" answered result type "${String(type)}", which this client does not handle`)
  }
  return reply
}