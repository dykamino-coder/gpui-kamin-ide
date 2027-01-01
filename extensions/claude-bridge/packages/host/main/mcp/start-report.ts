// How far an MCP server got in starting, and why it stopped there (PP-3).
// The transports pass the same points for every server: the process spawned
// (stdio), initialize answered (handshake.ts), tools/list answered, connected.
// The report rides the tool registration, so the server can tell "no servers"
// from "a server failed" and say which stage and why.
import type { McpServerStart } from '@kamin/bridge-contracts/types'
import type { McpServerState } from './transports/context'
import { errorText } from '@kamin/bridge-contracts/error-text'

const REASON_CHARS = 300

/** A connect begins: stdio servers start at their process, the others at initialize. */
export function beginStart(state: McpServerState): void {
  const stdio = state.config.type === 'stdio' || !state.config.type
  state.start = { stage: stdio ? 'spawn' : 'initialize' }
}

export function reachStage(state: McpServerState, stage: McpServerStart['stage']): void {
  state.start = { stage }
}

/** The connect failed in the stage it had reached. The reason is the error and,
 *  for a process, its last stderr line; never its environment. */
export function failStart(state: McpServerState, error: unknown): void {
  const message = errorText(error)
  const detail = state.permanentFailure ?? state.start?.lastStderr
  const reason = detail && !message.includes(detail) ? `${message}: ${detail}` : message
  state.start = { ...state.start, stage: state.start?.stage ?? 'spawn', failed: reason.slice(0, REASON_CHARS) }
}

/** A server that has not begun a connect has not failed: a stdio server whose
 *  tools are cached starts at its first call (`cachedTools`, manager.ts
 *  LAZY_STDIO_MCP), and a cold one may still be queued behind other launches.
 *  Only a connect that ran and stopped short is a failure. */
export function startReport(state: McpServerState, cachedTools?: number): McpServerStart {
  const start = state.start
  const pluginId = (state.config as { pluginId?: string }).pluginId
  return {
    id: state.config.id,
    name: state.config.name,
    ...(pluginId ? { pluginId } : {}),
    stage: start?.stage ?? 'spawn',
    ok: !start || (!start.failed && (start.stage !== 'ready' || state.status === 'connected')),
    ...(start?.failed ? { reason: start.failed } : {}),
    tools: start ? state.tools.length : (cachedTools ?? 0),
  }
}
