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

/** Only the first ask listens for replies and starts its timeout. An abort
 *  removes just its own place, even when the preceding turn takes minutes. */
export class AskQueue {
  private running = false
  private readonly waiting = new Set<(error?: SessionError) => void>()

  run(answer: () => Promise<AssistantReply>, signal: WaitOptions['signal']): Promise<AssistantReply> {
    if (!this.running) {
      this.running = true
      const turn = answer()
      const next = () => {
        this.running = false
        this.waiting.values().next().value?.()
      }
      turn.then(next, next)
      return turn
    }
    return new Promise((resolve, reject) => {
      const take = (error?: SessionError) => {
        this.waiting.delete(take)
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(this.run(answer, signal))
      }
      const abort = () => take(new SessionError('aborted', 'The wait for answer was cancelled'))
      if (signal?.aborted) return abort()
      this.waiting.add(take)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  returnWaiting(reason: string): void {
    for (const take of this.waiting) take(new SessionError('returned', reason))
  }
}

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

/** What an answer wait listens to: receipts, replies, and the session leaving
 *  its conversation (the user chose a new one, or the server moved the session
 *  to another). `send` sends the message. */
export interface AnswerEvents {
  onReceipt(listener: (update: SubmissionUpdate) => void): Unsubscribe
  conversation: Lifetime
  replies: SessionReplies
  conversationId(): string | null
  send(): void
  withdraw(error: SessionError): void
}

/** The answer to the message `id`: the last committed assistant reply of the
 *  turn that took it: replies after the engine read the message, until no turn
 *  runs. A reply with text wins over a later one of thinking only; a turn that
 *  committed only thinking answers with it (`text` empty). The engine may
 *  answer before its "read" receipt arrives (a fast turn ends while the server
 *  still confirms delivery): replies of a turn that started after the send
 *  count once the receipt comes. A message returned before that fails with `returned`; leaving the
 *  conversation fails it with `changed` (the next conversation's reply is not
 *  its answer). The first naming of a new conversation and a reconnect to the
 *  same one are not a change. `send` is called once the wait listens, never for
 *  a wait that ended first. */
export function untilAnswer(id: string, events: AnswerEvents, life: Lifetime, options: WaitOptions): Promise<AssistantReply> {
  return wait('answer', life, options, ASK_WAIT_MS, (resolve, fail) => {
    // The question may have waited behind another one across a change of chat.
    const changed = (reason: string) => fail(new SessionError('changed', reason))
    if (events.conversation.ended) {
      changed(events.conversation.reason())
      return () => {}
    }
    // Claude may create the initial transcript only after it takes the first
    // prompt. Its answer then arrives inside the file's initial replay.
    const fresh = !events.conversationId()
    let taken = false
    let answer: AssistantReply | null = null
    // Replies of a turn that started after the send, held until the receipt.
    let started = false
    let early: AssistantReply | null = null
    // Ended: a reply came after the engine took the message, and no turn runs.
    const finish = (): void => {
      if (taken && !events.replies.working && answer) resolve(answer)
    }
    const offReceipt = events.onReceipt((update) => {
      if (update.id !== id || update.actionRejected || !isFinal(update)) return
      if (update.rejected || update.state === 'cancelled') {
        fail(new SessionError('returned', update.warning ?? 'The message was returned'))
      } else if (update.localResponse !== undefined) {
        // The server answered the command itself: in the conversation it was sent in.
        resolve({ messageId: id, text: update.localResponse, thinking: '', notes: [], final: true, replayed: false, conversationId: events.conversationId() })
      } else {
        taken = true
        answer ??= early
        finish()
      }
    })
    const offReply = events.replies.onReply((reply) => {
      if (!reply.final || (reply.replayed && !(fresh && started && taken && reply.conversationId))) return
      if (!taken) {
        if (started && (reply.text || !early?.text)) early = reply
        return
      }
      if (reply.text || !answer?.text) answer = reply
      finish()
    })
    const offTurn = events.replies.onTurn((turn) => {
      if (turn.working) {
        started = true
        early = null
      }
      finish()
    })
    const offLeave = events.conversation.onEnd(changed)
    events.send()
    return () => {
      offReceipt()
      offReply()
      offTurn()
      offLeave()
    }
  }, events.withdraw)
}
