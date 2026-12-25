// Which engine driver observes a session's terminal-delivered commands, and
// what it is told: a delivery, the end of a command's pending life, an
// admission check before a navigation command, a typed text. The pending
// list itself and its receipts are terminal-command-receipts.ts.
import type { PtySession } from '../types/pty'
import type { PendingCommand, SessionStartSource } from './terminal-command-receipts'

interface CommandObserver {
  delivered?: (command: PendingCommand) => void
  admission?: (source: SessionStartSource) => string | undefined
  text?: () => void
  /** The driver settles commands itself (completion or cancellation). */
  settles?: boolean
}

const observers = new WeakMap<PtySession, CommandObserver>()

export function commandObserver(session: PtySession): CommandObserver | undefined {
  return observers.get(session)
}

function observer(session: PtySession): CommandObserver {
  let entry = observers.get(session)
  if (!entry) observers.set(session, (entry = {}))
  return entry
}

export function driverNavigation(
  session: PtySession,
  check: (source: SessionStartSource) => string | undefined,
  onText?: () => void,
): void {
  const entry = observer(session)
  entry.admission = check
  if (onText) entry.text = onText
}

export function terminalTextDelivered(session: PtySession): void {
  observers.get(session)?.text?.()
}

/** A driver that observes the native command's completion or cancellation. A
 * watcher it arms on delivery disarms on the command's `onEnd`. */
export function driverSettles(session: PtySession, onDelivered?: (command: PendingCommand) => void): void {
  const entry = observer(session)
  entry.settles = true
  if (onDelivered) entry.delivered = onDelivered
}

export function forgetCommandObserver(session: PtySession): void {
  observers.delete(session)
}
