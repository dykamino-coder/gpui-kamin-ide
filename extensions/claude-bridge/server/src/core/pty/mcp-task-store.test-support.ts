import type { TaskBodies } from './mcp-task-bodies'
import type { TaskLedger } from './mcp-task-ledger'
import type { TaskMarkers } from './mcp-task-markers'
import type { McpTaskStore } from './mcp-task-store'

/** The store's own parts, for the tests that watch or fail one of them. */
export function partsOf(store: McpTaskStore) {
  return store as unknown as { ledger: TaskLedger; bodies: TaskBodies; markers: TaskMarkers }
}
