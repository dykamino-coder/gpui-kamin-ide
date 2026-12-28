// Hands a tool call to the transport its connector is reached by.
import type { McpResult } from './tool-registry'
import { externalToolResult } from './tool-result'
import type { McpServerState, TransportContext } from './transports/context'
import { callHttpTool } from './transports/http'
import { sseJsonRpcRequest } from './transports/sse-legacy'
import { callStdioTool } from './transports/stdio'
import { callWsTool } from './transports/ws'

/** `raw`: the tool's name as its own server knows it. */
export async function callConnectorTool(
  ctx: TransportContext, found: { id: string; state: McpServerState; raw: string }, input: Record<string, unknown>,
): Promise<McpResult> {
  const { id, state, raw } = found
  if (state.config.type === 'http') return callHttpTool(ctx, id, raw, input)
  if (state.config.type === 'ws') return callWsTool(ctx, id, raw, input)
  if (state.config.type !== 'sse') return callStdioTool(ctx, id, raw, input)
  const result = await sseJsonRpcRequest(ctx, id, {
    jsonrpc: '2.0',
    id: state.nextRequestId++,
    method: 'tools/call',
    params: { name: raw, arguments: input },
  })
  return externalToolResult(result, state.toolSchemas.get(raw))
}
