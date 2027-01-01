import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { CodexAgentSession } from './codex-session'
import { MAX_SUBAGENTS, type ChildIdleListener, type SubagentListener } from './codex-subagents'

type Notice = Extract<AgentEvent, { kind: 'notice' }>

/** A cancelled parent can stop reporting subAgentActivity. Use a confirmed
 * child abort for that spawn, keeping successful intermediate turns private.
 * A v1 runtime reports no activity at all: the end of a child's turn is the
 * notice, given to the thread that spawned it (the session's or a subagent's). */
export function followActivity(
  agent: Pick<CodexAgentSession, 'events' | 'subagents'>,
  parent: (event: AgentEvent) => void,
  child: SubagentListener,
  onIdle?: ChildIdleListener,
): () => void {
  const pending = new Map<string, Notice>()
  const forwarded = new Set<string>()
  // Children whose lifecycle subAgentActivity reports (v2).
  const reported = new Set<string>()
  const report = (thread: string) => {
    if (reported.size >= MAX_SUBAGENTS * 4) reported.delete(reported.values().next().value!)
    reported.add(thread)
  }
  const offParent = agent.events.subscribe((event) => {
    if (event.kind === 'notice' && event.activity && event.turnId) {
      const { thread, kind } = event.activity
      report(thread)
      if (kind === 'started') {
        forwarded.delete(thread)
        if (pending.size >= MAX_SUBAGENTS) pending.delete(pending.keys().next().value!)
        pending.set(thread, event)
      } else if (['interrupted', 'failed', 'completed'].includes(kind)) {
        pending.delete(thread)
        if (forwarded.has(thread)) return
      }
    }
    parent(event)
  })
  const offChild = agent.subagents.subscribe((id, event, role) => {
    if (event.kind === 'notice' && event.activity) report(event.activity.thread)
    child(id, event, role)
    if (event.kind !== 'turn.completed' || event.threadId !== id) return
    if (!reported.has(id)) {
      const from = agent.subagents.parentOf(id)
      if (!from) return
      const notice: Notice = {
        kind: 'notice',
        threadId: from,
        at: event.at,
        turnId: event.turnId,
        level: event.status === 'completed' ? 'info' : 'warning',
        message: `Subagent ${id} ${event.status}`,
        activity: { thread: id, kind: event.status, id: `subagent-${event.status}-${event.turnId}`, who: id },
      }
      if (agent.subagents.ids.includes(from)) child(from, notice)
      else parent(notice)
      return
    }
    if (event.status === 'completed') return
    const start = pending.get(id)
    if (!start?.activity) return
    pending.delete(id)
    if (forwarded.size >= MAX_SUBAGENTS) forwarded.delete(forwarded.values().next().value!)
    forwarded.add(id)
    parent({
      ...start,
      at: event.at,
      level: 'warning',
      message: `Subagent ${start.activity.who} ${event.status}`,
      activity: { ...start.activity, kind: event.status },
    })
  }, onIdle)
  return () => {
    offParent()
    offChild()
  }
}
