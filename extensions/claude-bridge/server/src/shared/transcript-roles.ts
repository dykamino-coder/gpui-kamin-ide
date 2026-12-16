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
// Not unified yet: the submission receipts (webview/shared/submission-match.ts,
// server core/pty/transcript-prompts.ts) still keep their own row filter. They
// must call isMainChatUserEntry once the shared submission-contract package
// exists, so receipts and the chat agree on the same records.

export { agentReceipt, agentNotices, isAgentTerminal } from './agent-receipt'

/** The line the Claude CLI puts before a mailbox delivery (CLI 2.1.x). */
export const PEER_PREFIX = 'Another Claude session sent a message'
/** Envelope tags that carry a message written by someone other than the user. */
const PEER_TAGS = ['<teammate-message', '<cross-session-message']

type Block = { type?: unknown; text?: unknown }
export interface TranscriptUserRow {
  type?: string
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  isVisibleInTranscriptOnly?: boolean
  agentId?: unknown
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

/** The user's own input in the main chat. */
export function isMainChatUserEntry(entry: TranscriptUserRow): boolean {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary || entry.isVisibleInTranscriptOnly) return false
  if (entry.isSidechain || entry.agentId) return false
  const kind = (entry.origin as { kind?: unknown } | null | undefined)?.kind
  if (kind !== undefined && kind !== 'human' && kind !== 'user') return false
  const content = entry.message?.content
  if (Array.isArray(content) && content.length > 0 && content.every((b: Block) => b?.type === 'tool_result'))
    return false
  return !isPeerMessage(entry)
}
