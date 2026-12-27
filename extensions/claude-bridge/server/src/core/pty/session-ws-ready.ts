// When a session that just started counts as there for its client.
import { engineOrLegacy } from '../engine/engines'
import type { PtySession, SessionConfig } from '../types/pty'
import { engineDriver } from './engine-drivers'
import { sessionCliControl } from './session-cli-control'
import { resendSessionTitle } from './session-io'
import { publishReceiptWindow } from './submission-receipts'
import { untilInputReady } from './until-input-ready'

// Twenty CLIs booting at once on a small server can take well over ten seconds;
// waiting is better than falling back to terminal typing with a warning.
const INPUT_READY_MS = 30_000

/** A start succeeds only once the CLI accepts input; timeout refuses held input. */
export function untilChatTakesInput(session: PtySession, signal?: AbortSignal): Promise<void> {
  return untilInputReady(
    session,
    INPUT_READY_MS,
    () => {
      const control = sessionCliControl(session)
      return !control || control.inputReady()
    },
    { requireReady: true, signal },
  )
}

/** The CLI may have reported activity before the client learned this session id. */
export function publishAttachedState(session: PtySession, title = false): void {
  engineDriver(engineOrLegacy(session.engine)).reattached?.(session, 'ready')
  if (title) resendSessionTitle(session)
  const control = sessionCliControl(session)
  if (control?.authoritative()) control.snapshot()
  else publishReceiptWindow(session)
}

/** A client's per-chat thinking display, validated: unknown values keep the default. */
export function thinkingDisplayChoice(value: unknown): Pick<SessionConfig, 'thinkingDisplay'> {
  return value === 'summarized' || value === 'updates' ? { thinkingDisplay: value } : {}
}
