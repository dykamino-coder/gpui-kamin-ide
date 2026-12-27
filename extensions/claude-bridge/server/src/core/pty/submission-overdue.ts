// When a message handed to the CLI is no longer waited for, and what is known
// of it then: nothing of it may be lost without its sender being told.
import type { PtySession } from '../types/pty'
import { final, type Submission } from './cli-submission-state'
import { UNMATCHED_MS } from './submission-deadline'
import type { SubmissionTransport } from './submission-transport'

export const UNSETTLED = 'Waiting for the CLI to show whether it took this message.'
const UNEXPLAINED = 'Delivery could not be confirmed. Check the transcript before resending.'

export type Overdue =
  /** It stood in the composer and was taken out: its sender gets it back. */
  | { notSent: string }
  /** The CLI may have it. */
  | { unconfirmed: string }
  /** It may still stand in the composer: nothing else is typed until that is known. */
  | { waiting: string }

export function overdueDelivery(
  session: PtySession,
  sent: Submission | undefined,
  mod: SubmissionTransport,
  busy: boolean,
  handOffAt: number,
): Overdue | undefined {
  if (!sent || final(sent)) return undefined
  const now = Date.now()
  // Turned away by the CLI: its record of the message says why. Without one, read this far, nobody can.
  if (sent.turnedAwayAt !== undefined && sent.acceptedAt === undefined) {
    const read = session.jsonlWatcher?.readSince?.(sent.turnedAwayAt) !== false
    return read && now - sent.turnedAwayAt > UNMATCHED_MS ? { unconfirmed: UNEXPLAINED } : undefined
  }
  // A CLI with a queue of its own reports nothing of a text steered into it until a turn takes it.
  const silent = sent.acceptedAt === undefined && !(sent.cutIn && mod.steersQueue)
  if (silent) {
    if (busy || mod.reportsEveryEnd) return undefined
    if (now - Math.max(handOffAt, mod.progressAt?.(sent.id) ?? 0) <= 30_000) return undefined
    return { unconfirmed: 'The CLI did not confirm delivery. Check the transcript before resending.' }
  }
  if (sent.state !== 'sending') return undefined
  if (busy) {
    sent.idleSince = undefined
    return undefined
  }
  sent.idleSince ??= now
  if (now - sent.idleSince <= UNMATCHED_MS || session.jsonlWatcher?.readSince?.(sent.idleSince) === false)
    return undefined
  const taken = mod.takeBack ? mod.takeBack() : false
  if (taken === undefined) {
    sent.idleSince = now
    return { waiting: UNSETTLED }
  }
  return taken ? { notSent: 'Not sent: the turn ended before this message joined it.' } : { unconfirmed: UNEXPLAINED }
}
