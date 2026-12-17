// The waits of a BridgeSession built on its events: the session confirmed,
// and one question's answer (ask). Each settles once through wait(), so a
// timeout, the caller's AbortSignal and close() end it the same way.
import { isFinal, type SubmissionUpdate } from '@kamin/bridge-submissions'
import type { AssistantReply, SessionReplies } from './replies.js'
import type { SessionState } from './session-types.js'
import type { Unsubscribe } from './util.js'
import { SessionError, wait, type Lifetime, type WaitOptions } from './wait.js'

export const READY_WAIT_MS = 30_000
export const ASK_WAIT_MS = 600_000

/** Resolves when the server confirmed the session; a refusal that would repeat fails with `refused`. */
export function untilReady(
  session: { current(): SessionState; onState(listener: (state: SessionState) => void): Unsubscribe },
  life: Lifetime,
  options: WaitOptions,
): Promise<{ sessionId: string }> {
  return wait('session', life, options, READY_WAIT_MS, (resolve, fail) => {
    const check = (state: SessionState): void => {
      if (state.status === 'authenticated') resolve({ sessionId: state.sessionId })
      else if (state.status === 'error' && state.refusal !== undefined) fail(new SessionError('refused', state.error ?? 'Refused', state.refusal))
    }
    const off = session.onState(check)
    check(session.current())
    return off
  })
}

/** The answer to the message `id`: the last committed assistant reply of the
 *  turn that took it: replies after the engine read the message, until no turn
 *  runs. A message returned before that fails with `returned`. `send` sends the
 *  message: called once the wait listens, never for a wait that ended first. */
export function untilAnswer(
  id: string,
  events: { onReceipt(listener: (update: SubmissionUpdate) => void): Unsubscribe; replies: SessionReplies; send(): void },
  life: Lifetime,
  options: WaitOptions,
): Promise<AssistantReply> {
  return wait('answer', life, options, ASK_WAIT_MS, (resolve, fail) => {
    let taken = false
    let answer: AssistantReply | null = null
    // Ended: a reply came after the engine took the message, and no turn runs.
    const finish = (): void => {
      if (taken && !events.replies.working && answer) resolve(answer)
    }
    const offReceipt = events.onReceipt((update) => {
      if (update.id !== id || update.actionRejected || !isFinal(update)) return
      if (update.rejected || update.state === 'cancelled') {
        fail(new SessionError('returned', update.warning ?? 'The message was returned'))
      } else if (update.localResponse !== undefined) {
        const { conversationId } = answer ?? { conversationId: null }
        resolve({ messageId: id, text: update.localResponse, thinking: '', final: true, replayed: false, conversationId })
      } else {
        taken = true
      }
    })
    const offReply = events.replies.onReply((reply) => {
      if (!taken || !reply.final || reply.replayed || !reply.text) return
      answer = reply
      finish()
    })
    const offTurn = events.replies.onTurn(finish)
    events.send()
    return () => {
      offReceipt()
      offReply()
      offTurn()
    }
  })
}
