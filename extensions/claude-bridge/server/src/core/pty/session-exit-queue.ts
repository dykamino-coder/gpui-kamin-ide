// The end of a session's message queues. What no engine took goes back to its
// sender, and before session:exit: a client that hears the exit may leave this
// socket, and the frame that follows with it.
import type { PtySession } from '../types/pty'
import type { CarriedSubmission } from './cli-submission-state'
import { sessionCliControl } from './cli-control-registry'
import { clearSessionInputState } from './session-input-coordinator'
import { closeTerminalQueue } from './session-io'
import { returnPreparing } from './submission-expansion'
import { closeTerminalCommands } from './terminal-command-receipts'

/** Settles every waiting message of the session. A second call finds nothing. */
export function closeSessionQueues(session: PtySession): void {
  closeTerminalQueue(session)
  sessionCliControl(session)?.close()
  session.agentInput?.queue?.close()
  returnPreparing(session, 'The session ended before delivery.')
  clearSessionInputState(session)
  closeTerminalCommands(session)
}

export interface RetiredSubmissions {
  /** The leaving CLI never got them: they go to the next one. */
  moved: CarriedSubmission[]
  /** It got them and did not confirm: the user decides. */
  returned: CarriedSubmission[]
}

/** Another CLI or engine takes the chat over: what happens to the waiting messages. */
export function retireSessionQueues(session: PtySession): RetiredSubmissions {
  returnPreparing(session, 'The session changed before delivery.')
  return (sessionCliControl(session) ?? session.agentInput?.queue)?.retire() ?? { moved: [], returned: [] }
}
