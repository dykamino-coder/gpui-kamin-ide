import type { PtySession } from '../types/pty'
import type { SessionCliControl } from './session-cli-control'

export const controls = new WeakMap<PtySession, SessionCliControl>()

export function sessionCliControl(session: PtySession): SessionCliControl | undefined {
  return controls.get(session)
}

/** Escape for a session: see SessionCliControl.returnQueue; a ChatGPT chat
 *  returns the messages that wait for its turn's end (codex-held-submissions.ts). */
export function returnSessionQueue(session: PtySession | undefined, fromConsole: boolean): string[] {
  if (!session) return []
  const control = sessionCliControl(session)
  return (control ? control.returnQueue(fromConsole) : session.agentInput?.queue?.returnAll()) ?? []
}
