// The Bridge tool gate of an agy chat (PreToolUse): only gateway tools pass,
// whether the model calls one up front (`mcp_bridge_<tool>`) or on demand
// (`call_mcp_tool` after reading its schema file). The client still decides
// each call through mcp:call.
import { bridgeToolName, toolArgs } from './antigravity-steps'
import { sessionOffersTool, sessionToolReadOnly } from './mcp-session-catalog'
import { ownGatewaySchemaRead } from './antigravity-schema-files'
import type { PtySession } from '../types/pty'

export type GateDecision = { decision: 'auto_approve' | 'deny'; reason: string; planRefused?: true }

const ONLY_GATEWAY = 'Only Bridge MCP gateway tools are permitted'

/** `schemaRoot` is agy's `<appDir>/mcp/<server>`, where it writes the schemas of
 *  on-demand tools; agy 1.5.24 `read_file` takes the file as `Path`. Only this
 *  chat's own tools' schemas are readable (antigravity-schema-files.ts). */
export function bridgeToolGate(
  session: PtySession,
  call: unknown,
  server: string,
  schemaRoot: string,
  planRefusal: string,
): GateDecision {
  const named = call && typeof call === 'object' ? (call as { name?: unknown; args?: unknown }) : undefined
  if (named?.name === 'read_file' && ownGatewaySchemaRead(session, toolArgs(named.args).Path, schemaRoot))
    return { decision: 'auto_approve', reason: 'Read Bridge gateway tool schema' }
  const tool = bridgeToolName(call, server)
  if (tool === undefined || !sessionOffersTool(session, tool)) return { decision: 'deny', reason: ONLY_GATEWAY }
  // The chat's mode is enforced here: agy has no other tools to restrict.
  if (session.launchConfig?.permissionMode === 'plan' && !sessionToolReadOnly(session, tool))
    return { decision: 'deny', reason: planRefusal, planRefused: true }
  return { decision: 'auto_approve', reason: 'Bridge client permission gateway' }
}
