// The agents and teams of one chat, as its records tell of them. The reading of
// the records is in agent-records.ts; here is what they are kept in and found by.

export interface AgentInfo {
  id: string
  /** The label of its row, unique among its team or the agents without one. */
  name: string
  inputName: string
  description: string
  teamName?: string | undefined
  /** running = working; done = finished its task (idle_notification / completed);
   *  error = failed; terminated = kicked/shut down by the lead (not a natural
   *  finish). */
  status: 'running' | 'done' | 'error' | 'stopped' | 'terminated'
  /** Why a running agent was ended without a record of its own (its engine's session ended). */
  endReason?: string
  agentType?: string | undefined
  taskId?: string
  agentId?: string
  messages: Array<{ from: string; text: string; ts: number }>
  lastSeenAt?: string | undefined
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

export interface AgentTree {
  teams: Map<string, TeamInfo>
  standaloneAgents: Map<string, AgentInfo>
  /** By the call that spawned it. */
  pendingAgentCalls: Map<string, AgentInfo>
  teamNameAliases: Map<string, string>
  taskIdToAgent: Map<string, AgentInfo>
  agentIdToAgent: Map<string, AgentInfo>
  /** The name a reader knows an engine by. */
  engineName: (engine: string) => string
}

export function createAgentTree(engineName: (engine: string) => string = (engine) => engine): AgentTree {
  return {
    teams: new Map(),
    standaloneAgents: new Map(),
    pendingAgentCalls: new Map(),
    teamNameAliases: new Map(),
    taskIdToAgent: new Map(),
    agentIdToAgent: new Map(),
    engineName,
  }
}

/** Stable tree identity includes team and spawn ID, never display name alone. */
export function agentIdentity(agent: Pick<AgentInfo, 'teamName' | 'id'>): string {
  return JSON.stringify([agent.teamName ?? '', agent.id])
}

/** An agent by its label, across the teams and the agents without one. */
export function findAgentByName(tree: AgentTree | undefined, name: string): AgentInfo | undefined {
  if (!tree) return undefined
  const solo = tree.standaloneAgents.get(name)
  if (solo) return solo
  for (const team of tree.teams.values()) {
    const agent = team.agents.get(name)
    if (agent) return agent
  }
  return undefined
}

/** The agent a name or a mailbox address means: null when several answer to it. */
export function findTeammate(tree: AgentTree, recipient: string): AgentInfo | null | undefined {
  const exact = tree.agentIdToAgent.get(recipient)
  if (exact) return exact
  const candidates = new Set<AgentInfo>(tree.agentIdToAgent.values())
  for (const agent of tree.standaloneAgents.values()) candidates.add(agent)
  for (const team of tree.teams.values()) for (const agent of team.agents.values()) candidates.add(agent)
  const matches = [...candidates].filter((agent) => agent.name === recipient || agent.inputName === recipient)
  return matches.length > 1 ? null : matches[0]
}

/** The agent a child transcript belongs to: by its file, by the call that
 *  spawned it, then by name for a teammate whose id is its mailbox address. */
export function agentOfTranscript(tree: AgentTree, agentName: string, agentId?: string, callId?: string): AgentInfo | undefined {
  const base = agentBaseName(agentName)
  const exact = agentId && (tree.agentIdToAgent.get(agentId) ?? tree.agentIdToAgent.get(agentId.replace(/^agent-/, '')))
  const bound = exact || (callId && tree.pendingAgentCalls.get(callId)) || undefined
  const agent = bound ?? (findTeammate(tree, agentName) || (base !== agentName && findTeammate(tree, base)) || undefined)
  if (!agent || (!bound && agentId && agent.agentId && !agent.agentId.includes('@'))) return undefined
  return agent
}

/** `<name>-<n>@<team>` → `<name>`: the base name a running agent's id belongs to. */
export function agentBaseName(id: string): string {
  return id.split('@')[0]!.replace(/-\d+$/, '')
}

/** The label keys a row. A repeated receipt must keep its own row. */
export function availableName(members: Map<string, AgentInfo>, base: string, self?: AgentInfo): string {
  let label = base
  for (let n = 2; members.has(label) && members.get(label) !== self; n++) label = `${base} (${n})`
  return label
}

/** The agents an agent of `teamName` sits among. */
export function membersOf(tree: AgentTree, teamName: string | undefined): Map<string, AgentInfo> {
  return (teamName && tree.teams.get(teamName)?.agents) || tree.standaloneAgents
}
