// Production wiring of ClaudeAgentSession to the live PTY session registry.
// Kept apart from claude-session.ts so the adapter loads without session-core.
import { eventBus } from '../events/bus'
import { destroySession, getSession, submitText, writeInput } from '../pty/session-core'
import { interruptClaudeTurn } from '../pty/claude-turn'
import type { ClaudeSessionOps } from './claude-session'

export const claudeSessionOps: ClaudeSessionOps = {
  conversationId: (id) => getSession(id)?.cliConversationId ?? null,
  exists: (id) => getSession(id) !== undefined,
  submitText: (id, text, submissionId) => submitText(id, text, submissionId),
  interrupt: (id) => interruptClaudeTurn(id, getSession, writeInput),
  // A model pick is per chat: the CLI restarts with --model (claude-turn.ts
  // changeClaudeSettings), never `/model`, which saves the user's default.
  switchModel: () => false,
  destroy: (id, reason) => destroySession(id, reason),
  onDestroyed: (id, listener) =>
    eventBus.on('session:destroyed', (event) => {
      const data = event.data as { sessionId?: string; exitCode?: number | null }
      if (data?.sessionId === id) listener(typeof data.exitCode === 'number' ? data.exitCode : null)
    }),
}
