// Live session model-switch notes for in-place switches (Claude `/model`, or
// Codex fallback when native thread injection is unavailable). Kept as a leaf
// module alongside effort-note.ts so session-io does not pull engine drivers.

import type { PtySession } from './types'
import { CONTEXT_TAG } from '../engine/handoff'

const pendingNotes = new WeakMap<PtySession, string[]>()

/** Queue a synthetic switch notice for the live CLI's next user message. */
export function noteLiveModelSwitch(session: PtySession, notice: string): void {
  const list = pendingNotes.get(session) ?? []
  list.push(notice)
  pendingNotes.set(session, list)
}

/** Forget pending live notices (e.g., on process respawn). */
export function forgetLiveModelSwitch(session: PtySession): void {
  pendingNotes.delete(session)
}

/** Hidden `<bridge-context>` carrying pending in-place switches for this turn;
 *  null for slash commands or when none are queued. */
export function peekModelSwitchNote(
  session: PtySession,
  userText: string,
): { text: string; accepted: () => void } | null {
  const list = pendingNotes.get(session)
  if (!list?.length || userText.trimStart().startsWith('/')) return null
  const count = list.length
  const text = [`<${CONTEXT_TAG}>`, ...list, `</${CONTEXT_TAG}>`].join('\n')
  return {
    text,
    accepted: () => {
      const current = pendingNotes.get(session)
      if (!current) return
      current.splice(0, count)
      if (current.length === 0) pendingNotes.delete(session)
    },
  }
}
