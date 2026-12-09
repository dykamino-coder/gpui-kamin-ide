// Unified session title authority shared by all three engines.
//
// Precedence (highest wins):
//   custom   (3) — explicit user /rename <name> or native custom-title / Codex thread.name
//   ai       (2) — engine-generated title (Claude ai-title, Antigravity summary DB)
//   osc      (1) — PTY OSC 0/2 terminal title
//   fallback (0) — Bridge-derived initial title from transcript (always yields to native titles)

import type { PtySession } from './types'
import type { JsonlEntry } from '../../shared/jsonl-types'

export type TitleSource = 'fallback' | 'osc' | 'ai' | 'custom'

const SOURCE_RANK: Record<TitleSource, number> = {
  fallback: 0,
  osc: 1,
  ai: 2,
  custom: 3,
}

interface TitleState {
  title: string
  source: TitleSource
  rank: number
}

const titleStates = new WeakMap<PtySession, TitleState>()

/** Strip control characters, collapse whitespace and bound length. */
export function sanitizeSessionTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 256)
  return cleaned || null
}

/**
 * Parse a raw PTY OSC 0/2 title into a clean session title.
 * Unicode-aware: preserves Cyrillic and other non-Latin scripts while
 * filtering out default "Claude Code" status titles and leading spinner glyphs.
 */
export function parseOscSessionTitle(rawOscTitle: string): string | null {
  const trimmed = rawOscTitle.trim()
  if (!trimmed) return null
  // Default status title: only "Claude Code" plus non-letter/non-number glyphs.
  const withoutBrand = trimmed.replace(/Claude Code/g, '').replace(/[^\p{L}\p{N}]/gu, '')
  if (trimmed.includes('Claude Code') && withoutBrand.length === 0) return null
  // Strip leading icon/spinner prefix (✳, ⠂, ›, etc.) without erasing non-ASCII letters.
  const stripped = trimmed.replace(/^[^\p{L}\p{N}]+/u, '').trim()
  return sanitizeSessionTitle(stripped)
}

/**
 * Attempt to apply a candidate title with source precedence.
 * Returns the accepted sanitized title when it should be published, or null
 * when suppressed by a higher-precedence source or unchanged.
 */
export function acceptSessionTitle(session: PtySession, rawTitle: unknown, source: TitleSource): string | null {
  const title = sanitizeSessionTitle(rawTitle)
  if (!title) return null
  const rank = SOURCE_RANK[source]
  const current = titleStates.get(session)
  if (current && rank < current.rank) return null
  if (current && current.title === title && current.rank === rank && session.sessionTitle === title) return null
  const changed = session.sessionTitle !== title
  titleStates.set(session, { title, source, rank })
  session.sessionTitle = title
  rememberConversationTitle(session, { title, source })
  return changed ? title : null
}

// The last title of each conversation. A chat whose CLI was killed comes back
// as a new session of the same conversation; the new CLI does not repeat the
// title (terminal title, ai-title) until its next turn.
const MAX_REMEMBERED = 1000
const conversationTitles = new Map<string, { title: string; source: TitleSource }>()

function conversationKeys(session: PtySession): string[] {
  return [session.conversation?.id, session.cliConversationId].filter(
    (id): id is string => typeof id === 'string' && !!id,
  )
}

function rememberConversationTitle(session: PtySession, state: { title: string; source: TitleSource }): void {
  for (const id of conversationKeys(session)) {
    conversationTitles.delete(id)
    conversationTitles.set(id, state)
  }
  while (conversationTitles.size > MAX_REMEMBERED) conversationTitles.delete(conversationTitles.keys().next().value!)
}

/** The session's conversation was just named: file the title it already
 *  shows under it. A CLI often shows its title before it names the
 *  conversation, and repeating that title is no change to remember. */
export function fileConversationTitle(session: PtySession): void {
  const state = titleStates.get(session)
  if (state) rememberConversationTitle(session, { title: state.title, source: state.source })
}

/** The title a conversation last had in this server, for a new session of it. */
export function recallConversationTitle(
  session: PtySession,
  conversationIds: readonly (string | null | undefined)[],
): { title: string; source: TitleSource } | null {
  for (const id of [...conversationKeys(session), ...conversationIds]) {
    const state = id ? conversationTitles.get(id) : undefined
    if (state) return state
  }
  return null
}

/** Current title state of a session (for carry-over across switches/wakes). */
export function getSessionTitleState(session: PtySession): { title: string; source: TitleSource } | null {
  const state = titleStates.get(session)
  if (state) return { title: state.title, source: state.source }
  if (session.sessionTitle) return { title: session.sessionTitle, source: 'osc' }
  return null
}

/** Carry title and precedence from a retiring session to its replacement. */
export function carrySessionTitle(
  from: PtySession,
  to: PtySession,
  publish: (s: PtySession, t: string, src: TitleSource) => void,
): void {
  const state = getSessionTitleState(from)
  if (!state) return
  publish(to, state.title, state.source)
}

/** Reset transcript-derived title tracking on full replay (keeping none stale). */
export function resetSessionTitleState(session: PtySession): void {
  titleStates.delete(session)
}

/** Extract a title update from a native/unified JSONL transcript record. */
export function extractTranscriptTitle(entry: JsonlEntry): { title: string; source: TitleSource } | null {
  const raw = entry as unknown as Record<string, unknown>
  if (entry.type === 'custom-title') {
    const title = sanitizeSessionTitle(raw.customTitle)
    return title ? { title, source: 'custom' } : null
  }
  if (entry.type === 'ai-title') {
    const title = sanitizeSessionTitle(raw.aiTitle)
    return title ? { title, source: 'ai' } : null
  }
  return null
}
