import { agentReceipt, agentNotices, isAgentTerminal } from '../../../server/src/shared/agent-receipt'
import type { JsonlEntryData } from '../types/jsonl'
import { tabAgentTrees, recordAgentHistory, type AgentInfo, type AgentTreeState } from '../signals/agents'
import { findTeammate, inheritTeammateCycle, recordTeammateIdle, rememberFollowUp, acknowledgeFollowUp, applyFollowUps } from './teammate-follow-up'

/** A fresh, unpublished agent tree (replay staging builds into one of these
 *  and publishes it whole — see signals/agent-replay.ts). */
export function createAgentTree(): AgentTreeState {
  return {
    teams: new Map(),
    standaloneAgents: new Map(),
    pendingAgentCalls: new Map(),
    teamNameAliases: new Map(),
    taskIdToAgent: new Map(),
    agentIdToAgent: new Map(),
  }
}

function getOrCreateTree(tabId: string): AgentTreeState {
  const map = tabAgentTrees.value
  let tree = map.get(tabId)
  if (!tree) {
    tree = createAgentTree()
    // Mutate the inner map — signal will be triggered by callers
    map.set(tabId, tree)
  }
  return tree
}

/** Parse JSONL entries for agent/team activity. Returns true if anything changed.
 *  РЕПЛЕЙ ТОЖЕ строит дерево (инцидент «агенты работают, а Active 0»): пары
 *  tool_use→tool_result и idle-маркеры закрываются к концу реплея сами, так что
 *  давно умершие агенты приходят к done и уходят прунером в history, а агенты
 *  с НЕзакрытой парой — живые (PTY переживает рестарт клиента) — остаются
 *  running. Панель и так рендерит active только после перехода в live, поэтому
 *  промежуточные running реплея не мелькают. Страховка от ложного running при
 *  мёртвом PTY — staleness-прунер (STALE_RUNNING_MS). */
export function parseAgentEntries(tabId: string, entries: any[]): boolean {
  const tree = getOrCreateTree(tabId)
  const changed = parseAgentEntriesInto(tree, entries)
  if (changed) {
    // Trigger signal update
    tabAgentTrees.value = new Map(tabAgentTrees.value)
  }
  return changed
}

/** Parse entries into `tree` without touching any signal. Returns true if
 *  anything changed. Used by the live path (through the wrapper above) and
 *  by replay staging, which publishes the finished tree atomically. */
export function parseAgentEntriesInto(tree: AgentTreeState, entries: any[]): boolean {
  let changed = false

  for (const entry of entries) {
    if (entry.type === 'assistant') {
      const content = entry.message?.content
      if (!Array.isArray(content)) continue

      for (const block of content) {
        if (block.type !== 'tool_use') continue

        if (block.name === 'TeamCreate') {
          const teamName = block.input?.team_name
          if (teamName) {
            const existing = tree.teams.get(teamName)
            if (!existing) {
              tree.teams.set(teamName, { name: teamName, description: block.input?.description || '', status: 'active', agents: new Map() })
              changed = true
            } else {
              if (!existing.description && block.input?.description) { existing.description = block.input.description; changed = true }
              if (existing.status !== 'active') { existing.status = 'active'; changed = true } // re-created after a disband
            }
            // Re-parent any standalone agents that referenced this team but
            // were parked as solo because their Agent tool_use was parsed
            // before the TeamCreate had been seen.
            const target = tree.teams.get(teamName)!
            for (const [name, agent] of [...tree.standaloneAgents]) {
              if (agent.teamName === teamName) {
                target.agents.set(name, agent)
                tree.standaloneAgents.delete(name)
                changed = true
              }
            }
          }
        }

        if (block.name === 'Agent') {
          if (tree.pendingAgentCalls.has(block.id)) continue
          const inputName = block.input?.name || block.input?.description || 'agent'
          const rawTeamName = block.input?.team_name
          let teamName: string | undefined = rawTeamName

          if (teamName) {
            if (tree.teamNameAliases.has(teamName)) teamName = tree.teamNameAliases.get(teamName)!
            // Auto-create the team if Agent names one that we haven't seen yet —
            // the Agent tool_use can legally arrive before TeamCreate in the same
            // tool burst, and we must not scatter its members into standaloneAgents.
            if (!tree.teams.has(teamName)) {
              tree.teams.set(teamName, { name: teamName, description: '', agents: new Map() })
            }
          }

          const members = teamName ? tree.teams.get(teamName)!.agents : tree.standaloneAgents
          const prior = tree.standaloneAgents.get(inputName)
          const synthetic = prior?.id.startsWith('synthetic-') ? prior : undefined
          const agentName = availableName(members, inputName, synthetic)
          const agent: AgentInfo = {
            id: block.id,
            name: agentName,
            inputName,
            description: block.input?.description || '',
            teamName,
            status: 'running',
            agentType: block.input?.subagent_type,
            messages: [],
            lastSeenAt: entry.timestamp,
          }
          // Replay delivers the transcript newest-batch-first, so this teammate's
          // idle/shutdown notification may already have materialized a synthetic
          // standalone record (see the `<teammate-message>` branch). Fold that
          // record in instead of overwriting it with a fresh `running` — the
          // terminal status and messages are the newer facts (INC-2026-0002).
          if (synthetic) {
            agent.status = synthetic.status
            agent.messages = synthetic.messages
            inheritTeammateCycle(synthetic, agent)
            if (synthetic.agentId) agent.agentId = synthetic.agentId
            if (synthetic.lastSeenAt && (!agent.lastSeenAt || synthetic.lastSeenAt > agent.lastSeenAt)) agent.lastSeenAt = synthetic.lastSeenAt
            tree.standaloneAgents.delete(inputName)
          }
          tree.pendingAgentCalls.set(block.id, agent)
          members.set(agentName, agent)
          changed = true
        }

        if (block.name === 'TeamDelete') {
          const teamName = block.input?.team_name
          if (teamName) {
            // Disband, don't DROP: mark the team + its still-running members so the
            // Agents panel shows the team was dissolved (was silently deleted → the
            // user couldn't tell a team from a finished one). A re-created team
            // flips back to active above.
            const disband = (name: string): void => {
              const t = tree.teams.get(name)
              if (!t || t.status === 'disbanded') return
              t.status = 'disbanded'
              for (const a of t.agents.values()) if (a.status === 'running') a.status = 'terminated'
              changed = true
            }
            disband(teamName)
            const alias = tree.teamNameAliases.get(teamName)
            if (alias) disband(alias)
            for (const [, friendlyName] of tree.teamNameAliases) if (friendlyName === teamName) disband(friendlyName)
          }
        }

        if (block.name === 'SendMessage') {
          const recipient = block.input?.recipient
          const msgContent = block.input?.content
          const msgType = block.input?.type
          if (typeof recipient === 'string') {
            const agent = findTeammate(tree, recipient)
            if (agent && msgContent) { agent.messages.push({ from: 'team-lead', text: String(msgContent).substring(0, 500), ts: Date.now() }); changed = true }
            if (msgType === 'shutdown_request') {
              if (agent) { agent.status = 'terminated'; changed = true }
            } else if (!msgType || msgType === 'message') {
              changed = rememberFollowUp(tree, block.id, recipient) || changed
            }
          }
        }
      }
    }

    // tool_result blocks live in ARRAY content. A `continue` here used to skip
    // the rest of the loop body for STRING-content user entries — exactly the
    // shape teammate idle notifications and background task notifications
    // arrive in — so no teammate ever left `running` (INC-2026-0002).
    if (entry.type === 'user' && Array.isArray(entry.message?.content)) {
      const content = entry.message.content
      for (const block of content) {
        if (block.type === 'tool_result' && block.tool_use_id) {
          changed = acknowledgeFollowUp(tree, block.tool_use_id, entry.timestamp, !!block.is_error) || changed
          const pending = tree.pendingAgentCalls.get(block.tool_use_id)
          if (pending) {
            pending.lastSeenAt = entry.timestamp || pending.lastSeenAt
            if (!block.is_error && typeof block.asyncAgentId === 'string' && block.asyncAgentId) {
              pending.agentId = pending.taskId = block.asyncAgentId
              tree.agentIdToAgent.set(block.asyncAgentId, pending)
              tree.taskIdToAgent.set(block.asyncAgentId, pending)
              changed = true
              continue
            }
            const receipt = agentReceipt(block.content)
            const asyncLaunch = receipt.background
            const tur = (entry as JsonlEntryData).toolUseResult
            if (tur) {
              if (typeof tur.agentType === 'string' && !pending.agentType) pending.agentType = tur.agentType
              if (typeof tur.totalTokens === 'number') pending.totalTokens = tur.totalTokens
              if (typeof tur.totalToolUseCount === 'number') pending.totalToolUseCount = tur.totalToolUseCount
              if (typeof tur.totalDurationMs === 'number') pending.durationMs = tur.totalDurationMs
              if (!asyncLaunch) {
                if (tur.status === 'completed' && pending.status === 'running') { pending.status = 'done'; changed = true }
                else if ((tur.status === 'error' || tur.status === 'failed') && pending.status === 'running') { pending.status = 'error'; changed = true }
              }
            }
            const newName = receipt.name
            if (newName && newName !== pending.name) {
              const members = (pending.teamName && tree.teams.get(pending.teamName)?.agents) || tree.standaloneAgents
              const label = availableName(members, newName, pending)
              if (label !== pending.name && members.get(pending.name) === pending) {
                members.delete(pending.name)
                pending.name = label
                members.set(label, pending)
                changed = true
              }
            }
            const fileId = receipt.teammateId || (typeof tur?.agentId === 'string' ? tur.agentId : receipt.fileId)
            if (fileId && !pending.agentId) {
              pending.agentId = fileId
              tree.agentIdToAgent.set(fileId, pending)
              changed = true
            }
            if (pending.status === 'running') {
              if (block.is_error) { pending.status = 'error'; changed = true }
              // Teammates finish via idle_notification. Only blocking calls finish here.
              else if (!pending.teamName && !asyncLaunch && tur?.status !== 'teammate_spawned' && !receipt.teammate) { pending.status = 'done'; changed = true }
            }
          }
        }
      }
    }

    if (entry.type === 'user') {
      const content = entry.message?.content
      const textParts: string[] = []
      if (typeof content === 'string') {
        textParts.push(content)
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'text' && block.text) textParts.push(block.text)
          if (block.type === 'tool_result' && block.content) {
            if (typeof block.content === 'string') textParts.push(block.content)
            else if (Array.isArray(block.content)) {
              for (const sub of block.content) {
                if (sub.type === 'text' && sub.text) textParts.push(sub.text)
              }
            }
          }
        }
      }
      const text = textParts.join('\n')
      // Финал background-агента: task-notification с его agentId (= task-id) и
      // терминальным статусом. Это ЕДИНСТВЕННЫЙ сигнал завершения асинхронного
      // Agent-вызова — tool_result у него был мгновенным спавн-эхом.
      if (text.includes('<task-notification>')) {
        for (const { child, status } of agentNotices(text)) {
          const agent = tree.agentIdToAgent.get(child)
          if (agent && agent.status === 'running') {
            agent.status = status === 'completed' ? 'done' : status === 'stopped' ? 'stopped' : 'error'
            agent.lastSeenAt = entry.timestamp || agent.lastSeenAt
            changed = true
          }
        }
      }
      const tmRegex = /<teammate-message\s+teammate_id="([^"]+)"[^>]*>([\s\S]*?)<\/teammate-message>/g
      let tmMatch: RegExpExecArray | null
      while ((tmMatch = tmRegex.exec(text)) !== null) {
        const senderId = tmMatch[1]
        const msgBody = tmMatch[2].trim()
        let msgText = msgBody
        let msgType = ''
        let emittedAt: string | undefined
        try {
          const parsed = JSON.parse(msgBody)
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.type === 'string') msgType = parsed.type
            if (typeof parsed.timestamp === 'string') emittedAt = parsed.timestamp
            msgText = [parsed.summary, parsed.message, msgType].find(v => typeof v === 'string' && v) ?? msgBody
          }
        } catch { /* not json */ }

        let foundAgent = findTeammate(tree, senderId)
        if (foundAgent === null) continue
        // Proof-of-life for an agent whose TeamCreate/Agent tool_use got
        // wiped on replay→live — materialize a standalone entry so the
        // sidebar reflects the agent that CLI is actively talking with.
        if (!foundAgent) {
          foundAgent = {
            id: `synthetic-${senderId}-${Date.now()}`,
            name: senderId,
            inputName: senderId,
            description: '',
            status: 'running',
            messages: [],
            lastSeenAt: entry.timestamp,
          }
          tree.standaloneAgents.set(senderId, foundAgent)
          changed = true
        }
        if (foundAgent) {
          foundAgent.messages.push({ from: senderId, text: msgText.substring(0, 500), ts: Date.now() })
          foundAgent.lastSeenAt = entry.timestamp || foundAgent.lastSeenAt
          changed = true
          // Two distinct ends: a teammate FINISHED its task (idle_notification,
          // idleReason "available") → done; the lead KICKED it (shutdown/terminated)
          // → terminated. Splitting them is what the "was it disbanded / kicked?"
          // status needs. Without idle_notification a teammate never left "running"
          // once the premature spawn-time done was removed above.
          const isKicked = msgType === 'shutdown_approved' || msgType === 'shutdown_response'
            || msgType === 'teammate_terminated' || msgBody.includes('shutdown_approved')
          if (isKicked) foundAgent.status = 'terminated'
          else if (msgType === 'idle_notification') recordTeammateIdle(foundAgent, emittedAt, entry.timestamp)
        }
      }
    }

    if (entry.type === 'system') {
      const subtype = entry.subtype
      if (subtype === 'task_started' && entry.task_type === 'in_process_teammate') {
        const taskId = entry.task_id
        const desc = entry.description || ''
        if (taskId) {
          let matched: AgentInfo | undefined
          for (const team of tree.teams.values()) {
            for (const agent of team.agents.values()) {
              if (agent.status === 'running' && !agent.taskId) {
                if (!matched || (desc && agent.description.includes(desc))) matched = agent
              }
            }
          }
          if (!matched) {
            for (const agent of tree.standaloneAgents.values()) {
              if (agent.status === 'running' && !agent.taskId) {
                if (!matched || (desc && agent.description.includes(desc))) matched = agent
              }
            }
          }
          if (matched) { matched.taskId = taskId; tree.taskIdToAgent.set(taskId, matched) }
        }
      }
      if (subtype === 'task_notification') {
        const taskId = entry.task_id
        const status = entry.status
        if (taskId && isAgentTerminal(status)) {
          const agent = tree.taskIdToAgent.get(taskId)
          if (agent && agent.status === 'running') {
            agent.status = status === 'stopped' ? 'stopped' : status === 'failed' ? 'error' : 'done'
            changed = true
          }
        }
      }
    }
  }

  return applyFollowUps(tree) || changed
}

/** The label keys a panel row. A repeated receipt must keep its own row. */
function availableName(members: Map<string, AgentInfo>, base: string, self?: AgentInfo): string {
  let label = base
  for (let n = 2; members.has(label) && members.get(label) !== self; n++) label = `${base} (${n})`
  return label
}


/** Keep running calls addressable across replay and publish one history update. */
function archiveFinished(tabId: string, tree: AgentTreeState): boolean {
  const finished: AgentInfo[] = []
  const prune = (agents: Map<string, AgentInfo>) => {
    for (const [name, agent] of agents) {
      if (agent.status === 'running') continue
      finished.push(agent)
      agents.delete(name)
      // An indexed transcript still receives follow-ups and repeated spawn rows.
      if (!agent.agentId || tree.agentIdToAgent.get(agent.agentId) !== agent)
        tree.pendingAgentCalls.delete(agent.id)
    }
  }
  let changed = false
  for (const [name, team] of tree.teams) {
    if (team.status === 'disbanded') continue
    prune(team.agents)
    if (!team.agents.size) { tree.teams.delete(name); changed = true }
  }
  prune(tree.standaloneAgents)
  if (finished.length) recordAgentHistory(tabId, finished)
  return changed || finished.length > 0
}

export function markAllAgentsExited(tabId: string): boolean {
  const tree = tabAgentTrees.value.get(tabId)
  if (!tree) return false
  const changed = archiveFinished(tabId, tree)
  if (tree.teams.size || tree.standaloneAgents.size) scheduleStalePrune(tabId, tree)
  if (changed) tabAgentTrees.value = new Map(tabAgentTrees.value)
  return changed
}

/** Prefer the transcript and call IDs. Only unbound children and mailboxes need name fallback. */
export function touchAgentAlive(tabId: string, agentName: string, agentId?: string, callId?: string): void {
  const tree = tabAgentTrees.value.get(tabId)
  if (!tree) return
  const base = agentName.split('@')[0].replace(/-\d+$/, '')
  const exact = agentId && (tree.agentIdToAgent.get(agentId) ?? tree.agentIdToAgent.get(agentId.replace(/^agent-/, '')))
  const bound = exact || (callId && tree.pendingAgentCalls.get(callId))
  const agent = bound || findTeammate(tree, agentName) || (base !== agentName && findTeammate(tree, base))
  if (!agent || (!bound && agentId && agent.agentId && !agent.agentId.includes('@'))) return
  agent.lastSeenAt = new Date().toISOString()
}

/** Running-агент без единой новой записи столько времени считается умершим
 *  вместе с прежним PTY (resume мёртвой сессии оставляет незакрытые пары). */
// 15 мин: длинные background-агенты думают дольше 3 минут между записями
// своего файла — прежний потолок ложно гасил живых (прод-репорт).
const STALE_RUNNING_MS = 900_000

function scheduleStalePrune(tabId: string, tree: AgentTreeState): void {
  if (tree.staleTimer !== undefined) return
  const startedAt = Date.now()
  tree.staleTimer = setTimeout(() => {
    delete tree.staleTimer
    if (tabAgentTrees.peek().get(tabId) !== tree) return
    let changed = false
    const stale = (a: AgentInfo): boolean => {
      if (a.status !== 'running') return false
      const last = a.lastSeenAt ? Date.parse(a.lastSeenAt) : 0
      // Ни одной записи после перехода в live И последняя известная старше
      // порога — агент не подаёт признаков жизни.
      return (Number.isNaN(last) ? 0 : last) < startedAt
    }
    for (const team of tree.teams.values()) {
      for (const a of team.agents.values()) {
        if (stale(a)) { a.status = 'done'; changed = true }
      }
    }
    for (const a of tree.standaloneAgents.values()) {
      if (stale(a)) { a.status = 'done'; changed = true }
    }
    if (changed) {
      tabAgentTrees.value = new Map(tabAgentTrees.value)
      scheduleCleanup(tabId) // унесёт свежепомеченных done в history
    }
  }, STALE_RUNNING_MS)
}

/** Schedule removal of done/error agents from tree after 5s */
export function scheduleCleanup(tabId: string): void {
  const tree = tabAgentTrees.peek().get(tabId)
  if (!tree || tree.cleanupTimer !== undefined) return
  tree.cleanupTimer = setTimeout(() => {
    delete tree.cleanupTimer
    if (tabAgentTrees.peek().get(tabId) !== tree) return
    const changed = archiveFinished(tabId, tree)
    if (changed) {
      tabAgentTrees.value = new Map(tabAgentTrees.value)
    }
  }, 5000)
}
