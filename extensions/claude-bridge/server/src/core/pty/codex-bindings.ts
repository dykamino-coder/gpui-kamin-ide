// The ChatGPT side of each session that has one.
import type { PtySession } from '../types/pty'
import { loadCodexChoice, patchCodexChoice, type CodexChoice } from './codex-choice'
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

export function prepareCodexChoice(session: PtySession, change: CodexChoice): (() => void) | undefined {
  const threadId = codexBindings.get(session)?.agent.conversationId()
  if (!threadId) return () => {}
  const { settingsDir } = session
  try {
    loadCodexChoice(settingsDir, threadId)
  } catch {
    return
  }
  return () => patchCodexChoice(settingsDir, threadId, change)
}

export function saveCodexChoice(
  session: PtySession,
  change: CodexChoice,
  apply?: () => boolean,
): boolean | 'unsupported' {
  const commit = prepareCodexChoice(session, change)
  if (!commit) return false
  if (apply && !apply()) return 'unsupported'
  commit()
  return true
}
