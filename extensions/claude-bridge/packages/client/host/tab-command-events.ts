import { outcomeActivity } from './mcp-pipeline.js'
import type { McpEnding } from './mcp-types.js'
import type { PendingMcpExecution } from './mcp-pipeline-types.js'
import type { ClientMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type { ShellSnapshot } from '@kamin/bridge-contracts/commands'
import type { McpOutcome } from '../session/mcp-results.js'
import { CLIENT_INSTANCE } from '../session/util.js'

/** Read command state only when its event reporter requests a snapshot. */
export function commandSnapshot(
  pending: ReadonlyMap<string, PendingMcpExecution>,
  owner: string | undefined,
  shells: ShellSnapshot[],
  asked: { has(id: string): boolean },
): Extract<ClientMessage, { type: 'commands:report' }>['report'] {
  const calls: { id: string; output: string; waiting?: true }[] = []
  for (const [id, call] of pending) {
    if (call.taskOwner && call.taskOwner !== owner) continue
    calls.push({ id, output: call.output?.last() ?? '', ...(asked.has(id) ? { waiting: true } : {}) })
    if (calls.length === 128) break
  }
  return { calls, shells, instance: CLIENT_INSTANCE }
}

export function mcpActivity(requestId: string, call: PendingMcpExecution, ending: McpEnding<McpOutcome>) {
  return {
    requestId,
    toolName: call.toolName,
    input: call.input,
    timestamp: Date.now(),
    ...('type' in ending ? outcomeActivity(ending) : ending),
  }
}
