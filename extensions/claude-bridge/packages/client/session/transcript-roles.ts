// Who wrote a transcript `user` record. Engines store more than the user's own
// words as `type: "user"`: tool results, meta rows, compact summaries, child
// agent rows and messages from peers (teammates, other sessions, the team
// runtime). The chat bubble, the chat title, the prompt chain and the
// server's title derivation all ask this module, so a record is the user's in
// every view or in none.
//
// Structure decides first: `isMeta`, a non-human `origin.kind` (the Claude CLI
// sets both on queued peer, channel and task input), compact summaries,
// transcript-only rows, child-agent rows and tool-result rows. The Claude CLI
// submits mailbox deliveries from teammates as an ordinary prompt with none of
// those fields; for them the CLI itself recognises the envelope by its text
// (its own check: the text opens with the tag, or with the peer prefix line
// followed by the tag). This module applies the same envelope rule.
//
// Submission receipts use the shared submission-contract predicates. Keep
// their row classification aligned with the chat when changing these rules.

import { taskNotificationContent } from './task-notification.js'

/** The line the Claude CLI puts before a mailbox delivery (CLI 2.1.x). */
export const PEER_PREFIX = 'Another Claude session sent a message'
/** Envelope tags that carry a message written by someone other than the user. */
const PEER_TAGS = ['<teammate-message', '<cross-session-message', '<agent-message']
/** Other text the Claude CLI delivers under the user role: its own list of
 *  openers nobody typed (server/test-support/native-format-map/data/markers.json).
 *  Their names are ordinary words, so only a text that is the envelope and
 *  nothing else counts. */
const SERVICE = /^(?:\[[^\]\n]{1,80}\][ \t]*)?<(wake|relay|system-note|channel|thread|tick|mcp-resource-update|mcp-polling-update)(?=[\s>])[^>]*>[\s\S]*<\/\1>$/
/** What the Bridge itself submits for a plugin's monitor (host/bridge-host.ts);
 *  the Claude CLI wraps it as pasted text. */
const MONITOR = /^(?:<pasted_content id="[^"]*">\s*)?<plugin-monitor-notification>/

type Block = { type?: unknown; text?: unknown }
export interface TranscriptUserRow {
  type?: string
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  isVisibleInTranscriptOnly?: boolean
  agentId?: unknown
  subagentId?: unknown
  origin?: unknown
  message?: { content?: unknown }
}

function opensWithTag(text: string, at: number): boolean {
  return PEER_TAGS.some((tag) => text.startsWith(tag, at) && /[\s>]/.test(text.charAt(at + tag.length)))
}

/** A peer envelope: the tag itself, or the CLI's peer prefix line and then the tag. */
export function isPeerEnvelope(text: string): boolean {
  const body = text.trimStart()
  if (opensWithTag(body, 0)) return true
  if (!body.startsWith(PEER_PREFIX)) return false
  const line = body.indexOf('\n')
  return line > 0 && opensWithTag(body, line + 1)
}

/** A runtime notice that is neither the user's nor a peer's message. */
export function isServiceEnvelope(text: string): boolean {
  const body = text.trim()
  return MONITOR.test(body) || SERVICE.test(body)
}

/** The text blocks of a user record, joined; tool results carry no user text. */
export function userText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as Block[])
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

/** A user record that holds a message from a peer rather than the user. */
export function isPeerMessage(entry: TranscriptUserRow): boolean {
  return entry.type === 'user' && isPeerEnvelope(userText(entry.message?.content))
}

/** Only the row's own origin matters. An Agent tool result can name a
 * child inside its payload while still belonging to the main chat. */
export function isSubagentRecord(row: Pick<TranscriptUserRow, 'isSidechain' | 'agentId' | 'subagentId'>): boolean {
  return !!(row.isSidechain || row.agentId || row.subagentId)
}

/** The user's own input in the main chat. */
export function isMainChatUserEntry(entry: TranscriptUserRow): boolean {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary || entry.isVisibleInTranscriptOnly) return false
  if (isSubagentRecord(entry)) return false
  const origin = entry.origin as { kind?: unknown; asUser?: unknown } | null | undefined
  // A prompt a channel submits on the user's behalf (the Bridge's own, written
  // as { kind: 'plugin', asUser: true }) is the user's prompt.
  if (origin?.kind !== undefined && origin.kind !== 'human' && origin.kind !== 'user' && origin.asUser !== true)
    return false
  const content = entry.message?.content
  if (Array.isArray(content) && content.length > 0 && content.every((b: Block) => b?.type === 'tool_result'))
    return false
  if (taskNotificationContent(content) !== null) return false
  const text = userText(content)
  return !isPeerEnvelope(text) && !isServiceEnvelope(text)
}
