// The ChatGPT side of each session that has one.
import type { PtySession } from '../types/pty'
import { loadCodexChoice, writeCodexChoice, type CodexChoice } from './codex-choice'
import type { CodexSessionBinding } from './codex-session-binding'

const codexBindings = new WeakMap<PtySession, CodexSessionBinding>()

export function bindCodex(session: PtySession, binding: CodexSessionBinding): void {
  session.agentInput = binding
  codexBindings.set(session, binding)
}

/** The codex side of a session, for the WS verbs that are not plain input. */
export function codexBinding(session: PtySession): CodexSessionBinding | undefined {
  return codexBindings.get(session)
}

// Read before applying even a live selection. A failed read must not leave
// the active thread ahead of its persisted model or mode.
export const choiceUnavailable = 'Cannot read ChatGPT settings. Check the disk and permissions, then retry.'

export function saveCodexChoice(session: PtySession, change: CodexChoice, apply?: () => boolean): boolean {
  const threadId = codexBindings.get(session)?.agent.conversationId()
  if (!threadId) return apply?.() ?? true
  let saved
  try {
    saved = loadCodexChoice(session.settingsDir, threadId)
  } catch {
    return false
  }
  if (apply && !apply()) return false
  writeCodexChoice(session.settingsDir, threadId, { ...saved, ...change })
  return true
}
