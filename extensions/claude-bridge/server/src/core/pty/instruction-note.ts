// Live instruction updates for running PTY sessions (Claude and Antigravity).
//
// Claude receives `--append-system-prompt` and `CLAUDE.md` at process spawn;
// Antigravity reads `GEMINI.md` at process spawn. When the user edits Base
// Prompt or synced CLAUDE.md/AGENTS.md mid-conversation, we update the session
// files / launchConfig (for future respawns and switches) AND queue one update
// for the next user turn. It reaches the model through the engine's own channel
// for system text, never inside the user's message: a block in a user turn that
// says "your instructions changed" is what a prompt injection looks like, and
// the model is right to distrust it (live, 08.12).
//   Claude       the CLI's UserPromptSubmit hook context (hooks/routes.ts);
//   Antigravity  a system message step on PreInvocation (antigravity-hooks.ts);
//   Codex        its turn context (CodexSessionBinding.turnContext()).

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { createHash } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { syncedInstructions } from './synced-instructions'

interface PendingUpdate {
  basePrompt?: string
  synced?: string
  rev: object
}

const pending = new WeakMap<PtySession, PendingUpdate>()
const lastSyncedHash = new WeakMap<PtySession, string>()

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

/** The synced instructions a launch is about to give its process. A launch
 *  takes it BEFORE it writes CLAUDE.md / GEMINI.md: an edit that lands while
 *  the files are written or the CLI starts then differs from the baseline and
 *  is noted once (at worst repeating what the process already read), never
 *  lost. Taken after the files, such an edit would be counted as known. */
export function syncedInstructionsBaseline(
  tokenHash: string | undefined,
  cwd: string | undefined,
  engine: AgentEngineId,
): string {
  return sha(syncedInstructions(tokenHash, cwd, engine))
}

/** Bind a launch's baseline (syncedInstructionsBaseline) to its new session. */
export function recordInitialSyncedInstructions(session: PtySession, baseline: string): void {
  lastSyncedHash.set(session, baseline)
}

/** Queue a one-time hidden update if synced CLAUDE.md/AGENTS.md changed mid-session.
 *  A session without a baseline never reports a change: what its process was
 *  given is unknown, and the full instructions would repeat its own files. */
export function noteSyncedInstructionsUpdated(session: PtySession): boolean {
  if (session.agentInput) return false
  const text = syncedInstructions(session.bearerHash, session.cwd, session.engine)
  const hash = sha(text)
  const prev = lastSyncedHash.get(session)
  lastSyncedHash.set(session, hash)
  if (prev === undefined || prev === hash) return false
  const cur = pending.get(session)
  pending.set(session, { ...cur, synced: text, rev: {} })
  return true
}

/** Update a live session's Base Prompt (launchConfig + live hidden note).
 *  Never mutates Antigravity's published generation GEMINI.md in place:
 *  Antigravity generations are immutable and updated only via prepare/apply
 *  or on the next process start/wake, while the live process receives the
 *  delta through the one-time hidden `<bridge-context>` note. */
export function applyBasePromptUpdate(session: PtySession, basePrompt: string): boolean {
  const next = typeof basePrompt === 'string' ? basePrompt : ''
  const prev = session.launchConfig?.basePrompt ?? ''
  if (session.launchConfig) {
    session.launchConfig = { ...session.launchConfig, basePrompt: next }
  } else {
    session.launchConfig = { cwd: session.cwd, basePrompt: next, bearerHash: session.bearerHash, host: session.host }
  }
  if (next.trim() === prev.trim()) return false
  // Codex delivers updated instructions dynamically via CodexSessionBinding.turnContext().
  if (!session.agentInput) {
    const cur = pending.get(session)
    pending.set(session, { ...cur, basePrompt: next, rev: {} })
  }
  return true
}

/** Clear pending live updates when a session respawns with fresh launch args/files. */
export function forgetInstructionsUpdate(session: PtySession): void {
  pending.delete(session)
}

/** The updated Base Prompt and/or synced instructions the next real user turn
 *  owes the model, as plain text for the engine's system channel; null for a
 *  slash command (no model turn is certain) or Codex. `accepted` once the
 *  engine has taken it. */
export function peekInstructionUpdate(
  session: PtySession,
  userText: string,
): { text: string; accepted: () => void } | null {
  if (session.agentInput) return null
  const item = pending.get(session)
  if (!item || userText.trimStart().startsWith('/')) return null
  const parts: string[] = []
  if (item.basePrompt !== undefined) {
    const trimmed = item.basePrompt.trim()
    parts.push(
      trimmed
        ? `The user changed their User Instructions (Base Prompt) in the Bridge settings during this chat. They replace the earlier User Instructions:\n\n${trimmed}`
        : 'The user cleared their User Instructions (Base Prompt) in the Bridge settings during this chat; disregard the earlier User Instructions section.',
    )
  }
  if (item.synced !== undefined) {
    const trimmed = item.synced.trim()
    parts.push(
      trimmed
        ? `Synced user/project instructions were updated during this chat and replace earlier synced instructions:\n\n${trimmed}`
        : 'Synced user/project instructions were cleared during this chat.',
    )
  }
  if (parts.length === 0) return null
  const rev = item.rev
  const text = parts.join('\n\n')
  return {
    text,
    accepted: () => {
      if (pending.get(session)?.rev === rev) pending.delete(session)
    },
  }
}
