import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { setComposerQuestion } from './composer-view'
import { needsTerminalDelivery } from './terminal-delivery-policy'
import { NOT_SHOWN } from './session-paste'
import { getSessionInputSnapshot, sessionInputAllowed, submitCoordinatedText } from './session-input-coordinator'

/** Joins the terminal of a CLI that has the mod to it: what is typed there goes by the mod's leave,
 *  and the mod says when the composer is empty. */
export function bindModTerminal(session: PtySession, mod: CliModTransport, blocked: () => boolean): void {
  mod.terminalDelivery = modTerminalDelivery(session, blocked)
  setComposerQuestion(session, (then) => mod.whenEmpty(then))
}

/** The messages of a CLI with the mod that go through its terminal: every one the person enters.
 *  Commands and mentions, which the CLI expands, are typed there; the mod itself puts the plain
 *  ones into the composer (`filled`), and the terminal only presses Enter. */
export function modTerminalDelivery(
  session: PtySession,
  blocked: () => boolean,
): NonNullable<CliModTransport['terminalDelivery']> {
  return {
    needs: needsTerminalDelivery,
    send(text, done, whenShown, stopped, filled) {
      // The arm response carries a newer input snapshot than dispatch did.
      // Nothing reached the PTY yet: this is waiting, not a failed delivery.
      if (blocked()) return done('waiting')
      const input = getSessionInputSnapshot(session)
      if (input.rawInputDirty || input.activeKind || input.queuedSubmissions) return done('waiting')
      // The interrupted line is back in the composer, a shell line with its mode:
      // the message must not run as a part of either.
      if (stopped) session.pty.write('\x15\x7f')
      let why: string | undefined
      submitCoordinatedText(
        session,
        text,
        (sent) => done(!sent && !sessionInputAllowed(session) ? 'waiting' : sent, why),
        undefined,
        () => !blocked(),
        undefined,
        { whenShown, filled, notShown: () => (why = NOT_SHOWN) },
      )
    },
  }
}
