import type { PtySession } from '../types/pty'
import { sessionWasUsed } from '../pty/session-policy'
import type { HookInputPayload } from './types'

/** A lifecycle hook of the session's CLI arrived. */
export function noteCliHook(session: PtySession, event: string, payload: HookInputPayload): void {
  // The CLI writes its transcript around every hook: look now rather than on
  // the next discovery poll (new chats) or a missed fs event.
  void session.jsonlWatcher?.poke?.(event === 'SessionStart' ? payload : undefined)
  sessionWasUsed(session)
}
