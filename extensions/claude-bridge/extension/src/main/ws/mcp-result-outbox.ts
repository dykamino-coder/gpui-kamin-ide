// The results outbox of a tab (@kamin/bridge-client/host), with this host's
// native UTF-8 length and its opt-in MCP diagnostics.
import { McpResultOutbox as Outbox } from '@kamin/bridge-client/host'
import type { ClientMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { mcpDiagnostic } from '@kamin/bridge-client/node'
import { MCP_RESULT_LIMITS } from '@kamin/bridge-client/host'

export { MCP_RESULT_LIMITS }
export type McpOutcome = Extract<ClientMessage, { type: 'mcp:response' | 'mcp:denied' }>

export class McpResultOutbox extends Outbox<McpOutcome> {
  constructor(sendFrame: (frame: string, bytes: number) => boolean) {
    super(sendFrame, { byteLength: (frame) => Buffer.byteLength(frame), diagnostic: mcpDiagnostic })
  }
}