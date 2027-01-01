// Unified session title authority shared by all three engines.
//
// Precedence (highest wins):
//   custom   (4) — explicit user /rename <name> or native custom-title
//   ai       (3) — engine-generated title (Claude ai-title, Antigravity summary DB)
//   osc      (2) — PTY OSC 0/2 terminal title
//   prompt   (1) — first prompt, only when there is no generated name
//   fallback (0) — Bridge-derived initial title from transcript (always yields to native titles)
//
// An IDE name the person did not type is not a title source at all: it is the
// IDE's automatic "Session N" or this server's own title echoed back. Records
// such names left in transcripts (`ai-title` with `nativeSaved`, written by
// 1.0.182 candidates) are ignored when read; see isIdeCachedTitle.

import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { conversationText, type ConversationRecord } from '@kamin/bridge-contracts/conversation-records'
import { isMainChatUserEntry } from '@kamin/bridge-contracts/transcript-roles'
import { promptDisplayText } from '@kamin/bridge-submissions'
import { withoutContextBlocks } from '../engine/context-block'
import { runtimeCounter } from '../utils/runtime-counters'

export type TitleSource = 'fallback' | 'osc' | 'ai' | 'prompt' | 'custom'

const SOURCE_RANK: Record<TitleSource, number> = {
  fallback: 0,
  osc: 2,
  ai: 3,
  prompt: 1,
  custom: 4,
}

/** A title record an IDE wrote from a name the person did not type. */
export function isIdeCachedTitle(entry: unknown): boolean {
  return !!entry && typeof entry === 'object' && (entry as { nativeSaved?: unknown }).nativeSaved === true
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
  const cleaned = promptDisplayText(raw)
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
  const trimmed = promptDisplayText(rawOscTitle)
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
  // The first prompt names the chat; later prompts do not rename it.
  if (current?.source === 'prompt' && source === 'prompt') return null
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
runtimeCounter('conversationTitles', () => conversationTitles.size)

function conversationKeys(session: PtySession): string[] {
  return [session.conversation?.id, session.cliConversationId].filter(
    (id): id is string => typeof id === 'string' && !!id,
  )
}

function rememberConversationTitle(session: PtySession, state: { title: string; source: TitleSource }): void {
  for (const id of conversationKeys(session)) {
    const key = `${session.tokenId}\0${id}`
    conversationTitles.delete(key)
    conversationTitles.set(key, state)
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

/** The session moved to another conversation (`/clear`, `/resume`): the title it
 *  shows belongs to the one it left. */
export function leaveConversationTitle(session: PtySession): void {
  titleStates.delete(session)
  session.sessionTitle = null
}

/** The title a conversation last had in this server, for a new session of it. */
export function recallConversationTitle(
  session: PtySession,
  conversationIds: readonly (string | null | undefined)[],
): { title: string; source: TitleSource } | null {
  for (const id of [...conversationKeys(session), ...conversationIds]) {
    const state = id ? conversationTitles.get(`${session.tokenId}\0${id}`) : undefined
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

function stripNoise(text: string): string {
  return promptDisplayText(text)
    .replace(/<bridge_session_context>[\s\S]*?<\/bridge_session_context>/g, ' ')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<\/?bash-input>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .trim()
}

/** A short title from free text as a person reads it (promptDisplayText): its first
 *  sentence or clause, about 60 characters on a word boundary. Null for a command (`/name`) or no text. */
export function titleSnippet(raw: string): string | null {
  const cleaned = stripNoise(raw)
  if (!cleaned || cleaned.startsWith('/')) return null
  const firstLine = cleaned.split(/[\r\n.!?]+/)[0]?.trim() ?? cleaned
  const words = firstLine.split(/\s+/).filter(Boolean)
  if (!words.length) return null
  let out = ''
  for (const word of words) {
    const next = out ? `${out} ${word}` : word
    if (next.length > 60 && out) break
    out = next
    if (out.length >= 48) break
  }
  return sanitizeSessionTitle(out)
}

/** The title a record gives the chat when it is the user's own prompt: the one
 *  rule for every engine. A peer's message, a tool result, a meta or compact
 *  row and the context Bridge adds to a prompt (an engine switch's history
 *  among it) are not the user's words. */
export function promptTitle(entry: JsonlEntry): string | null {
  if (!isMainChatUserEntry(entry)) return null
  return titleSnippet(withoutContextBlocks(conversationText(entry as ConversationRecord)))
}

/** Extract a title update from a native/unified JSONL transcript record. */
export function extractTranscriptTitle(entry: JsonlEntry): { title: string; source: TitleSource } | null {
  const raw = entry as unknown as Record<string, unknown>
  if (entry.type === 'user') {
    const title = promptTitle(entry)
    return title ? { title, source: 'prompt' } : null
  }
  if (entry.type === 'custom-title') {
    const title = sanitizeSessionTitle(raw.customTitle)
    return title ? { title, source: 'custom' } : null
  }
  if (entry.type === 'ai-title') {
    if (isIdeCachedTitle(raw)) return null
    const title = sanitizeSessionTitle(raw.aiTitle)
    return title ? { title, source: 'ai' } : null
  }
  return null
}
