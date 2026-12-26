// What a session is still busy with. Everything that may stop, restart or put
// to sleep its engine asks here.
import type { PtySession } from '../types/pty'
import { sessionCliControl } from './session-cli-control'
import { inputBudget } from './session-input-budget'

export type SessionWork = 'turn' | 'submission' | 'status-unknown'

/** null: idle. undefined: nothing here knows the engine's state. The engine
 *  knows its turn and its own queue. A message on its way there (hooks, a file
 *  being written, the terminal's queue, the typing itself) only Bridge knows. */
export function sessionWork(session: PtySession): SessionWork | null | undefined {
  const engine = session.agentInput?.liveWork ? session.agentInput.liveWork() : sessionCliControl(session)?.liveWork()
  return engine ?? (inputBudget(session).holdsMessage() ? 'submission' : engine)
}
