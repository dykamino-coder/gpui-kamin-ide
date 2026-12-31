/** The last segment index of a tab, replayed to a newly opened panel. */
export interface CachedSegmentIndex {
  boundaries: { ts: string }[]
  counts: number[]
  left?: [number, number][]
  /** Always complete when supplied. Older servers omit it. */
  toolUsage?: { name: string; count: number; failed: number; lastTs: string }[]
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

/** The answer without an index. None ever arrives for a chat before its first
 *  message: that chat has no tool calls, any other chat's are still unknown. */
export function noSegmentIndex(beforeFirstTurn: boolean): CachedSegmentIndex {
  return { boundaries: [], counts: [], ...(beforeFirstTurn ? { toolUsage: [] } : {}) }
}
