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

/** Records a model or effort change of a codex chat (merged with earlier ones). */
export function saveCodexChoice(session: PtySession, change: CodexChoice): void {
  const threadId = codexBindings.get(session)?.agent.conversationId()
  if (!threadId) return
  writeCodexChoice(session.settingsDir, threadId, { ...loadCodexChoice(session.settingsDir, threadId), ...change })
}
