// The durable task journal (@kamin/bridge-client/node) in the profile's state folder.
import { McpExecutorJournal } from '@kamin/bridge-client/node'
import { bridgeStatePath } from '@kamin/bridge-host/main/bridge-state'

export { EXECUTOR_LIMITS, type ExecutionClaim } from '@kamin/bridge-client/host'
export { McpExecutorJournal }

const journals = new Map<string, McpExecutorJournal>()
export function mcpExecutorJournal(): McpExecutorJournal {
  const directory = bridgeStatePath('mcp-executor')
  let journal = journals.get(directory)
  if (!journal) { journal = new McpExecutorJournal(directory); journals.set(directory, journal) }
  return journal
}