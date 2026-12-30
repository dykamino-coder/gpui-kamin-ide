// The MCP initialize handshake every transport runs: one offer, one reading of
// the answer. The revisions are declared in contracts (mcp-revisions.ts).
import { serverIcon } from '../../catalog-icons/registry'
import {
  MCP_CLIENT_OFFER,
  acceptMcpInitialize,
  type McpRevisionRefusal,
} from '@kamin/bridge-contracts/mcp-revisions'
import type { TransportContext } from './context'
import { reachStage } from '../start-report'

export const MCP_CLIENT_INFO = { name: 'open-claude-bridge', version: '4.0.0' }
/** What this client really answers: form elicitation (relayed to the chat or
 *  asked in its own dialog). Sampling is not implemented, so it is not declared. */
export const MCP_CLIENT_CAPABILITIES = { elicitation: {} }

/** The initialize request: the newest revision this client implements. */
export function initializeRequest(requestId: number) {
  return {
    jsonrpc: '2.0' as const,
    id: requestId,
    method: 'initialize',
    params: { protocolVersion: MCP_CLIENT_OFFER, capabilities: MCP_CLIENT_CAPABILITIES, clientInfo: MCP_CLIENT_INFO },
  }
}

/** A server answered a revision this client does not speak. */
export class McpRevisionError extends Error {
  override readonly name = 'McpRevisionError'
  constructor(readonly refusal: McpRevisionRefusal) {
    super(refusal.message)
  }
}

/** Reads an initialize result: the agreed revision and capabilities go on the
 *  server's state and into its log. A revision this client does not speak is a
 *  permanent, shown failure (no reconnect loop): McpRevisionError. */
export function acceptInitialize(ctx: TransportContext, id: string, transport: string, result: any): void {
  const state = ctx.servers.get(id)!
  const accepted = acceptMcpInitialize(state.config.name, result?.protocolVersion)
  if (!accepted.ok) {
    state.revisionRefusal = accepted.refusal
    state.permanentFailure = accepted.refusal.message
    ctx.appendLog(id, 'error', `[${transport}] ${accepted.refusal.message}`)
    throw new McpRevisionError(accepted.refusal)
  }
  reachStage(state, 'tools')
  state.protocolVersion = accepted.revision
  state.revisionRefusal = undefined
  state.capabilities = result?.capabilities ?? {}
  const info = result?.serverInfo
  state.iconKey = serverIcon(state.config, info?.icons)
  const server = info?.name ? `server "${info.name}" v${info.version ?? '?'}, ` : ''
  ctx.appendLog(id, 'info', `[${transport}] ← initialize ok: ${server}protocol ${accepted.revision} (offered ${MCP_CLIENT_OFFER})`)
}
