// What every hook input Bridge builds says about its session and prompt, the
// same for every engine and as Claude Code says it (code.claude.com/docs/en/
// hooks, checked 2026-12-16): `session_id` is the engine's own conversation,
// the one its transcript is named after, from the session's first event on;
// `prompt` is what the user typed. Bridge's own context around a prompt (an
// engine switch's history, synced instructions) is not the user's text.
import type { PtySession } from '../types/pty'
import { engineDriver } from '../pty/engine-drivers'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import { withoutContextBlocks } from '../engine/context-block'

/** The session id of a hook input. `reported`: the id the engine's own hook
 *  callback names. Else the native session the engine opened (Codex starts its
 *  thread before the first prompt, which its journal shows only later), else
 *  the one it declared, and only before any of those Bridge's own id. */
export function hookSessionId(session: PtySession, reported?: unknown): string {
  if (typeof reported === 'string' && reported) return reported
  const opened = engineDriver(session.engine ?? 'claude')?.openedNativeId?.(session)
  return opened || nativeConversationIdentity(session) || session.id
}

/** The prompt of a UserPromptSubmit input: the typed text. */
export function typedPrompt(text: string): string {
  return withoutContextBlocks(text)
}
