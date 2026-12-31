import type { PtySession } from '../types/pty'
import { startDeadline, waitForStart } from './start-context'
import { runObservedLifecycle } from './bridge-lifecycle'

// agy can keep the process alive across a change of conversation or a
// compaction. Use its SessionStart when present, otherwise the next model call.
export type Restart = 'compact' | 'resume' | 'clear'
interface InvocationState {
  prompts: Map<string, string>
  // PostToolUse has no injectSteps field. Send its context at the next invocation.
  pending: Map<string, string[]>
  restart?: { conversation: string; source: Restart; deadline: number }
  early?: string
  fallback?: string
  starts: Map<string, { text?: string }>
}

const states = new WeakMap<PtySession, InvocationState>()

export function invocationState(session: PtySession): InvocationState {
  let state = states.get(session)
  if (!state) states.set(session, (state = { prompts: new Map(), pending: new Map(), starts: new Map() }))
  return state
}

export function restartAntigravityHooks(session: PtySession, conversation: string, source: Restart): void {
  const state = invocationState(session)
  // A native callback can arrive just before the observer learns the new id.
  if (source !== 'compact' && state.early === conversation) {
    delete state.early
    return
  }
  delete state.fallback
  state.starts.delete(conversation)
  state.restart = { conversation, source, deadline: startDeadline() }
}

type RunHooks = (
  session: PtySession,
  event: string,
  native: Record<string, unknown>,
  source?: Restart,
  onStart?: (text: string) => void,
) => Promise<Record<string, unknown>>

export async function withRestarts(
  runHooks: RunHooks,
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const state = invocationState(session)
  const id = String(native.conversationId ?? native.conversation_id ?? session.id)
  const restart = state.restart?.conversation === id ? state.restart : undefined
  const nativeStart = nativeEvent === 'SessionStart'
  if (nativeEvent === 'PreInvocation' && state.early === id) delete state.early
  if (nativeStart && state.fallback === id) {
    delete state.fallback
    return {}
  }
  if (nativeStart || (restart && nativeEvent === 'PreInvocation')) {
    if (restart) delete state.restart
    if (!nativeStart) state.fallback = id
    else if (!restart) state.early = id
    const start: { text?: string } = {}
    state.starts.set(id, start)
    const deadline = restart?.deadline ?? startDeadline()
    const work = runHooks(session, 'SessionStart', native, restart?.source, (text) => {
      start.text = text
    })
    const result = await waitForStart(work, deadline)
    if (nativeStart) {
      if (!start.text || state.starts.get(id) !== start) return result ?? {}
      state.starts.delete(id)
      return { injectSteps: [{ systemMessage: { systemMessage: start.text } }] }
    }
  }
  if (nativeEvent === 'PreInvocation') {
    const text = state.starts.get(id)?.text
    if (text) {
      state.starts.delete(id)
      state.pending.set(id, [...(state.pending.get(id) ?? []), text])
    }
  }
  return runHooks(session, nativeEvent, native)
}

export function afterCompaction(session: PtySession, id: string, trigger: 'manual' | 'auto', live: boolean): void {
  void runObservedLifecycle(session, { event: 'PostCompact', trigger })
  // The initial drain may be replaying old compactions from the journal.
  if (live) restartAntigravityHooks(session, id, 'compact')
}
