// codex has no subagent hook, but a ChatGPT session owns its subagents'
// threads (codex/codex-subagents.ts) and hears their turns. A subagent's turn
// is its work on the task it was given (spawn, or a later send_input): its
// start runs SubagentStart, its end (or the thread's end mid-turn) runs
// SubagentStop with the last thing it said, matched by its role, as Claude
// Code matches the subagent's type.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import { runObservedLifecycle } from './bridge-lifecycle'

/** codex's role for a subagent spawned without one. */
const DEFAULT_ROLE = 'default'

/** `role`: the subagent's role as CodexSubagents heard it from its start. */
export function codexSubagentHooks(
  session: PtySession,
): (agentId: string, event: AgentEvent, role?: string | null) => void {
  // Subagents in a turn, with the last message each said in it.
  const working = new Map<string, string>()
  return (agentId, event, role) => {
    const agentType = role || DEFAULT_ROLE
    if (event.kind === 'turn.started' && !working.has(agentId)) {
      working.set(agentId, '')
      void runObservedLifecycle(session, { event: 'SubagentStart', agentId, agentType })
    } else if (event.kind === 'message.assistant' && working.has(agentId)) {
      working.set(agentId, event.text)
    } else if ((event.kind === 'turn.completed' || event.kind === 'session.exited') && working.has(agentId)) {
      const lastMessage = working.get(agentId) || undefined
      working.delete(agentId)
      void runObservedLifecycle(session, { event: 'SubagentStop', agentId, agentType, lastMessage })
    }
  }
}
