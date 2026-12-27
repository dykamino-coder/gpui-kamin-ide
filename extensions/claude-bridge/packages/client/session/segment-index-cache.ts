import type { ToolUsage } from './tool-usage-index.js'

/** The last segment index of a tab, replayed to a newly opened panel. */
export interface CachedSegmentIndex {
  boundaries: { ts: string }[]
  counts: number[]
  /** Always complete when supplied. Older servers omit it. */
  toolUsage?: ToolUsage[]
  agentRows?: unknown[]
  /** The Todos and Plan lists of the whole transcript (server task-history-index). */
  lists?: object | undefined
  /** The lists did not change up to this place of the file: sent in place of `lists`. */
  listsReadTo?: number
  /** Every child agent of the session (server child-agent-index.ts). */
  childAgents?: unknown[]
}

/** Lists and agent metadata are sent only when they changed:
 *  an index without it keeps the last one. A null index (a new conversation)
 *  drops everything. */
export function mergeSegmentIndex(
  prev: CachedSegmentIndex | null,
  index: CachedSegmentIndex | null,
): CachedSegmentIndex | null {
  if (!index || !prev) return index
  return {
    ...(prev.agentRows && { agentRows: prev.agentRows }),
    ...(prev.lists && { lists: prev.lists }),
    ...(prev.childAgents && { childAgents: prev.childAgents }),
    ...index,
  }
}
