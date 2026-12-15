import type { PtySession } from '../types/pty'
import { clientTool, DEFAULT_CALL_MS, LONG_CALL_MS, EXTERNAL_CALL_MAX_MS } from '@kamin/bridge-contracts/client-tools'

// How long a model's call of a Bridge gateway tool may run, the same for every
// engine: Claude Code's default MCP_TOOL_TIMEOUT (~27.8 h), pinned so a CLI
// update cannot shorten it. A tool waiting on the user or a long build must not
// be cut off by the CLI; the client's own deadlines bound the call instead
// (extension request-deadline.ts).
export const MCP_TOOL_TIMEOUT_MS = 100_000_000

/** Match the client executor's built-in priority. External servers have an
 * extra minute to return their own timeout error after the client limit. */
export function mcpCallTimeoutMs(session: Pick<PtySession, 'registeredTools'>, toolName: string): number | null {
  const builtin = clientTool(toolName)
  if (builtin) return builtin.timeoutMs
  if (toolName === 'WebSearch' || toolName === 'Monitor') return LONG_CALL_MS
  if (session.registeredTools?.some((tool) => tool.name === toolName)) return EXTERNAL_CALL_MAX_MS + 60_000
  return DEFAULT_CALL_MS
}
