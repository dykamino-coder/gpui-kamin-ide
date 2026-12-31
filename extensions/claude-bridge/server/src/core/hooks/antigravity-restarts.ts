import type { PtySession } from '../types/pty'
import { runObservedLifecycle } from './bridge-lifecycle'

// agy can keep the process alive across a change of conversation or a
// compaction. Use its SessionStart when present, otherwise the next model call.
export type Restart = 'compact' | 'resume' | 'clear'
interface InvocationState {
  prompts: Map<string, string>
  // PostToolUse has no injectSteps field. Send its context at the next invocation.
  pending: Map<string, string[]>
  restart?: { conversation: string; source: Restart }
}

const states = new WeakMap<PtySession, InvocationState>()

export function invocationState(session: PtySession): InvocationState {
  let state = states.get(session)
  if (!state) states.set(session, (state = { prompts: new Map(), pending: new Map() }))
  return state
}

export function restartAntigravityHooks(session: PtySession, conversation: string, source: Restart): void {
  invocationState(session).restart = { conversation, source }
}

type RunHooks = (
  session: PtySession,
  event: string,
  native: Record<string, unknown>,
  source?: Restart,
  defer?: boolean,
) => Promise<Record<string, unknown>>

export async function withRestarts(
  runHooks: RunHooks,
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const state = invocationState(session)
  const { restart } = state
  if (
    restart &&
    (nativeEvent === 'PreInvocation' || nativeEvent === 'SessionStart') &&
    restart.conversation === (native.conversationId ?? native.conversation_id)
  ) {
    delete state.restart
    if (nativeEvent === 'SessionStart') return runHooks(session, nativeEvent, native, restart.source)
    // Leave the context for the same conversation's PreInvocation, just
    // like PostToolUse. Use the native adapter for matchers, once and policy.
    await runHooks(session, 'SessionStart', native, restart.source, true)
  }
  return runHooks(session, nativeEvent, native)
}

export function afterCompaction(session: PtySession, id: string, trigger: 'manual' | 'auto', live: boolean): void {
  void runObservedLifecycle(session, { event: 'PostCompact', trigger })
  // The initial drain may be replaying old compactions from the journal.
  if (live) restartAntigravityHooks(session, id, 'compact')
}
