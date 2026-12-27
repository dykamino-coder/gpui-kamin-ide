import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { needsTerminalDelivery } from './terminal-delivery-policy'
import { NOT_SHOWN } from './input-transaction'
import { getSessionInputSnapshot, sessionInputAllowed, submitWithdrawableText } from './session-input-coordinator'

/** The messages of a CLI with the mod that go through its terminal: commands and
 *  mentions the CLI expands, and the first message after the CLI was stopped there. */
export function modTerminalDelivery(
  session: PtySession,
  blocked: () => boolean,
): NonNullable<CliModTransport['terminalDelivery']> {
  return {
    needs: needsTerminalDelivery,
    send(text, done, whenShown, stopped) {
      // The arm response carries a newer input snapshot than dispatch did.
      // Nothing reached the PTY yet: this is waiting, not a failed delivery.
      if (blocked()) return done('waiting')
      const input = getSessionInputSnapshot(session)
      if (input.rawInputDirty || input.activeKind || input.queuedSubmissions) return done(false)
      // The interrupted line is back in the composer, a shell line with its mode:
      // the message must not run as a part of either.
      if (stopped) session.pty.write('\x15\x7f')
      let why: string | undefined
      submitWithdrawableText(session, {
        text,
        written: (sent) => done(!sent && !why && !sessionInputAllowed(session) ? 'waiting' : sent, why),
        guard: () => !blocked(),
        whenShown,
        unseen: () => (why = NOT_SHOWN),
      })
    },
  }
}
