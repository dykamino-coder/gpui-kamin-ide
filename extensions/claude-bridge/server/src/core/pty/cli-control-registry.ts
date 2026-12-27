import { publishReceiptWindow } from './receipt-window'
import { submissionReceiptIds } from './submission-receipts'
import type { PtySession } from '../types/pty'
import type { SessionCliControl } from './session-cli-control'

import { returnPreparing } from './submission-expansion'

export const controls = new WeakMap<PtySession, SessionCliControl>()

export function sessionCliControl(session: PtySession): SessionCliControl | undefined {
  return controls.get(session)
}

/** Escape for a session: see SessionCliControl.returnQueue; a ChatGPT chat
 *  returns the messages that wait for its turn's end (codex-held-submissions.ts). */
export function returnSessionQueue(session: PtySession | undefined, fromConsole: boolean): string[] {
  if (!session) return []
  const control = sessionCliControl(session)
  if (control) return control.returnQueue(fromConsole)
  const returned = session.agentInput?.queue?.returnAll() ?? []
  return [...returned, ...returnPreparing(session, undefined, 'identified')]
}

/** What a page needs after its connection was away: the console state of a CLI
 *  session, and for every engine the messages this session accepted. */
export function replayReceiptWindow(session: PtySession): void {
  const control = sessionCliControl(session)
  if (control) control.replay()
  else publishReceiptWindow(session, submissionReceiptIds(session))
}
