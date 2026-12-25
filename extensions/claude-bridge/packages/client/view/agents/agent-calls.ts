// What an assistant's own tool calls do to the agent tree: a team made or
// dissolved, an agent spawned, a message sent to one.
import type { AgentBlock } from './agent-records.js'
import { availableName, findTeammate, membersOf, type AgentInfo, type AgentTree } from './agent-tree.js'
import { inheritTeammateCycle, rememberFollowUp } from './teammate-follow-up.js'

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

export function readAgentCall(tree: AgentTree, block: AgentBlock, timestamp: string | undefined): boolean {
  switch (block.name) {
    case 'TeamCreate': return createTeam(tree, block)
    case 'Agent': return spawnAgent(tree, block, timestamp)
    case 'TeamDelete': return disbandTeam(tree, text(block.input?.team_name))
    case 'SendMessage': return sendMessage(tree, block)
    default: return false
  }
}

function createTeam(tree: AgentTree, { input }: AgentBlock): boolean {
  const name = text(input?.team_name)
  if (!name) return false
  const description = text(input?.description)
  let changed = false
  let team = tree.teams.get(name)
  if (!team) {
    team = { name, description, status: 'active', agents: new Map() }
    tree.teams.set(name, team)
    changed = true
  } else {
    if (!team.description && description) { team.description = description; changed = true }
    if (team.status !== 'active') { team.status = 'active'; changed = true } // re-created after a disband
  }
  // Agents of this team that were parked without one, because their call was
  // read before the team was made.
  for (const [label, agent] of [...tree.standaloneAgents]) {
    if (agent.teamName !== name) continue
    team.agents.set(label, agent)
    tree.standaloneAgents.delete(label)
    changed = true
  }
  return changed
}

function spawnAgent(tree: AgentTree, { id, input }: AgentBlock, timestamp: string | undefined): boolean {
  if (id === undefined || tree.pendingAgentCalls.has(id)) return false
  const inputName = text(input?.name) || text(input?.description) || 'agent'
  const given = text(input?.team_name) || undefined
  const teamName = given && (tree.teamNameAliases.get(given) ?? given)
  // The call may legally arrive before TeamCreate in the same burst: its members
  // must not be scattered among the agents without a team.
  if (teamName && !tree.teams.has(teamName)) tree.teams.set(teamName, { name: teamName, description: '', agents: new Map() })

  const members = membersOf(tree, teamName)
  const prior = tree.standaloneAgents.get(inputName)
  const synthetic = prior?.id.startsWith('synthetic-') ? prior : undefined
  const agent: AgentInfo = {
    id,
    name: availableName(members, inputName, synthetic),
    inputName,
    description: text(input?.description),
    teamName,
    status: 'running',
    agentType: text(input?.subagent_type) || undefined,
    messages: [],
    lastSeenAt: timestamp,
  }
  // Replay delivers the transcript newest-batch-first, so this teammate's
  // idle/shutdown notification may already have materialized a synthetic
  // standalone record (teammate-notices.ts). Fold that record in instead of
  // overwriting it with a fresh `running` — the terminal status and messages
  // are the newer facts (INC-2026-0002).
  if (synthetic) {
    agent.status = synthetic.status
    agent.messages = synthetic.messages
    inheritTeammateCycle(synthetic, agent)
    if (synthetic.agentId) agent.agentId = synthetic.agentId
    if (synthetic.lastSeenAt && (!agent.lastSeenAt || synthetic.lastSeenAt > agent.lastSeenAt)) agent.lastSeenAt = synthetic.lastSeenAt
    tree.standaloneAgents.delete(inputName)
  }
  tree.pendingAgentCalls.set(id, agent)
  members.set(agent.name, agent)
  return true
}

/** The team stays, marked, with its running members ended: the panel shows it
 *  was dissolved. A team made again becomes active in createTeam. */
function disbandTeam(tree: AgentTree, teamName: string): boolean {
  if (!teamName) return false
  let changed = false
  const disband = (name: string): void => {
    const team = tree.teams.get(name)
    if (!team || team.status === 'disbanded') return
    team.status = 'disbanded'
    for (const agent of team.agents.values()) if (agent.status === 'running') agent.status = 'terminated'
    changed = true
  }
  disband(teamName)
  const alias = tree.teamNameAliases.get(teamName)
  if (alias) disband(alias)
  for (const friendlyName of tree.teamNameAliases.values()) if (friendlyName === teamName) disband(friendlyName)
  return changed
}

function sendMessage(tree: AgentTree, { id, input }: AgentBlock): boolean {
  const recipient = input?.recipient
  if (typeof recipient !== 'string') return false
  const { content, type } = input!
  const agent = findTeammate(tree, recipient)
  let changed = false
  if (agent && content) {
    agent.messages.push({ from: 'team-lead', text: String(content).substring(0, 500), ts: Date.now() })
    changed = true
  }
  if (type === 'shutdown_request') {
    if (!agent) return changed
    agent.status = 'terminated'
    return true
  }
  if (type && type !== 'message') return changed
  return rememberFollowUp(tree, id, recipient) || changed
}
