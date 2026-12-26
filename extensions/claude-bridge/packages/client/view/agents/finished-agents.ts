// The agents that are over: they leave the tree and stay in a chat's history.
import { agentIdentity, type AgentInfo, type AgentTree } from './agent-tree.js'

/** Takes the finished agents, and teams left empty, out of the tree. Running
 *  calls stay addressable across a replay. */
export function takeFinishedAgents(tree: AgentTree): { finished: AgentInfo[]; changed: boolean } {
  const finished: AgentInfo[] = []
  const take = (agents: Map<string, AgentInfo>): void => {
    for (const [name, agent] of agents) {
      if (agent.status === 'running') continue
      finished.push(agent)
      agents.delete(name)
      // An indexed transcript still receives follow-ups and repeated spawn rows.
      if (!agent.agentId || tree.agentIdToAgent.get(agent.agentId) !== agent) tree.pendingAgentCalls.delete(agent.id)
    }
  }
  let emptied = false
  for (const [name, team] of tree.teams) {
    if (team.status === 'disbanded') continue
    take(team.agents)
    if (team.agents.size) continue
    tree.teams.delete(name)
    emptied = true
  }
  take(tree.standaloneAgents)
  return { finished, changed: emptied || finished.length > 0 }
}

/** `batch` joined to a history, newest first. One row for each spawn, so
 *  another run of the same name keeps its own. */
export function joinFinishedAgents(history: readonly AgentInfo[], batch: readonly AgentInfo[]): AgentInfo[] {
  const latest = new Map<string, AgentInfo>()
  for (const agent of [...batch].reverse()) {
    const key = agentIdentity(agent)
    if (!latest.has(key)) latest.set(key, agent)
  }
  return [...latest.values(), ...history.filter((old) => !latest.has(agentIdentity(old)))]
}

/** Ends the running agents that gave no sign of life since `since` (ms): their
 *  call stayed open because the process they lived in is gone. */
export function endSilentAgents(tree: AgentTree, since: number): boolean {
  let changed = false
  const end = (agents: Map<string, AgentInfo>): void => {
    for (const agent of agents.values()) {
      if (agent.status !== 'running') continue
      const last = agent.lastSeenAt ? Date.parse(agent.lastSeenAt) : 0
      if ((Number.isNaN(last) ? 0 : last) >= since) continue
      agent.status = 'done'
      changed = true
    }
  }
  for (const team of tree.teams.values()) end(team.agents)
  end(tree.standaloneAgents)
  return changed
}
