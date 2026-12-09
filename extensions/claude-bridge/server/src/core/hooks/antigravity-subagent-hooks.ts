// agy has no subagent hook, but its own tool hooks see the call that starts its
// subagents (`invoke_subagent`, antigravity-steps.ts): PreToolUse allowed is
// their start, PostToolUse their end (the call returns when they finished).
// Bridge runs SubagentStart and SubagentStop from these, one per subagent,
// with the subagent's type as the matcher value, as Claude Code does.
import type { PtySession } from '../pty/types'
import { antigravitySubagents } from '../pty/antigravity-steps'
import { runObservedLifecycle } from './bridge-lifecycle'

export function observeAntigravitySubagents(
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
  answer: object | undefined,
): void {
  if (nativeEvent !== 'PreToolUse' && nativeEvent !== 'PostToolUse') return
  const call = native.toolCall as { id?: unknown } | undefined
  const subagents = antigravitySubagents(call)
  if (!subagents || typeof call?.id !== 'string') return
  // A denied call starts nothing.
  if (nativeEvent === 'PreToolUse' && (answer as { decision?: unknown } | undefined)?.decision === 'deny') return
  const event = nativeEvent === 'PreToolUse' ? 'SubagentStart' : 'SubagentStop'
  subagents.forEach((subagent, index) => {
    const agentId = subagents.length > 1 ? `${call.id}:${index}` : (call.id as string)
    void runObservedLifecycle(session, { event, agentId, agentType: subagent.typeName })
  })
}
