export interface AgentInfo {
  id: string
  name: string
  inputName: string
  description: string
  teamName?: string
  /** running = working; done = finished its task (idle_notification / completed);
   *  error = failed; terminated = kicked/shut down by the lead (not a natural
   *  finish). */
  status: 'running' | 'done' | 'error' | 'stopped' | 'terminated'
  /** Why a running agent was ended without a record of its own (its engine's session ended). */
  endReason?: string
  agentType?: string
  taskId?: string
  agentId?: string
  messages: Array<{ from: string; text: string; ts: number }>
  lastSeenAt?: string
  // Completion summary, read from the Agent tool_result's structured
  // `toolUseResult` (not the free-text): richer + more reliable than regex.
  totalTokens?: number
  totalToolUseCount?: number
  durationMs?: number
  /** The model the child ran, as its journal names it; absent when the journal names none. */
  model?: string
  /** `id` of the agent whose transcript spawned this one; absent for the main chat's own children. */
  parentId?: string
}

/** One child of the session as the server's child index reports it (server
 *  core/pty/child-agent-index.ts): sent with the segment index, whichever
 *  transcript is open, parents before their children. */
export interface ChildAgentRecord {
  id: string
  parent: string | null
  call?: string
  type?: string
  model?: string
  state: 'running' | 'completed' | 'failed' | 'stopped' | 'unknown'
  startedAt?: string
  endedAt?: string
  /** Why it ended when no record of its own says so (its engine process stopped). */
  endReason?: string
  /** Lifecycle rows of the agents this child spawned. */
  rows?: unknown[]
}

export interface TeamInfo {
  name: string
  description: string
  /** active = live; disbanded = TeamDelete seen (kept so the panel can show the
   *  team was dissolved rather than silently dropping it). */
  status?: 'active' | 'disbanded'
  agents: Map<string, AgentInfo>
}

export interface AgentTreeState {
  cleanupTimer?: ReturnType<typeof setTimeout>
  staleTimer?: ReturnType<typeof setTimeout>
  teams: Map<string, TeamInfo>
  standaloneAgents: Map<string, AgentInfo>
  pendingAgentCalls: Map<string, AgentInfo>
  teamNameAliases: Map<string, string>
  taskIdToAgent: Map<string, AgentInfo>
  agentIdToAgent: Map<string, AgentInfo>
}
