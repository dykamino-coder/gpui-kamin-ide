// The computer of a chat is gone: its files and commands are there, so the
// agent has nothing to work with and must not go on spending (INC-2026-0385).
// A short break stays unnoticed. After that a working chat ends the way a
// server restart ends it: the CLI gets time to finish its writes, the turn gets
// a service row, and what waited behind it goes back to the person.
import { warnLog } from '../logging'
import { sessionClosing } from '../hooks/session-end'
import { registeredTimers } from '../utils/registered-timers'
import { INTERACTIVE_TOOLS } from './interactive-tools'
import { settleAbandonedTasks } from './mcp-tasks'
import { interruptedTurn } from './restart-notice'
import { closeSessionQueues } from './session-exit-queue'
import { pendingMcpCalls } from './session-mcp-call'
import { sessions } from './session-registry'
import { destroySession } from './session-teardown'
import { sessionWork } from './session-work'
import { keepLeftWindow } from './sleep-window'
import type { PtySession } from '../types/pty'

const { setTimeout } = registeredTimers('core.pty.session-absence')

/** The pauses between a client's attempts grow to 30 s, so after a break of half a minute the next one can come
 *  62 s after the first. With the 28 s a silent break may stay unseen this ends before the two minutes after which
 *  a CLI gives up on a command of the computer and thinks on. */
export const AWAY_MS = 75_000
/** The app said that it restarts for an update. */
export const UPDATE_MS = 5 * 60_000
const CHECK_MS = 5_000

export const awayMs = (): number => Number(process.env.OCB_AWAY_MS || AWAY_MS)

/** A question to the person costs nothing while it waits, and its card is worth keeping. */
function asksPerson(session: PtySession): boolean {
  if (session.pendingElicitations.size) return true
  for (const call of pendingMcpCalls.values())
    if (call.sessionId === session.id && (call.asked || INTERACTIVE_TOOLS.has(call.toolName))) return true
  return false
}

/** A client that declared no tools and brought none has nothing the agent could miss. */
const hasWorkplace = ({ host, registeredTools }: PtySession): boolean =>
  !host || host.tools.length > 0 || !!registeredTools?.length

/** Called as the client leaves: ends the chat once it works with nobody there for longer than `allowed`. A chat at
 *  rest keeps its process for a quick return, until something in it starts to work by itself. */
export function watchAbsence(session: PtySession, allowed = awayMs()): void {
  if (!hasWorkplace(session)) return
  const left = session.detachedAt
  const deadline = Date.now() + allowed
  const check = () => {
    if (!left || session.detachedAt !== left || session.teardown || sessions.get(session.id) !== session) return
    // Agents in the background answer while the chat itself rests.
    const works = !!sessionWork(session) || session.lastActivityAt.getTime() > deadline
    if (!works || asksPerson(session)) {
      setTimeout(check, Math.min(CHECK_MS, allowed)).unref?.()
      return
    }
    void settleAbandonedTasks(session, allowed)
    const recorded = leaveWork(session, 'computer_away', true)
    destroySession(session.id, 'computer_away')
    void recorded.catch((error) => warnLog('Absent chat: its end was not recorded', { error: String(error) }))
  }
  setTimeout(check, allowed).unref?.()
}

/** Before the session is destroyed: what its next opening tells the client. Settles once the turn's row is written. */
export function leaveWork(session: PtySession, cause: 'computer_away' | 'app_closed', works?: boolean): Promise<void> {
  const record = interruptedTurn(session, cause, works)
  closeSessionQueues(session)
  const settle = keepLeftWindow(session, !!record)
  return sessionClosing(session).done.then(() => {
    settle()
    record?.()
  })
}
