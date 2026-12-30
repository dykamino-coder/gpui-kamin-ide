import { SYNTHETIC_USER_TEXTS } from './transcript-noise.js'
import { isMainChatUserEntry, isPeerEnvelope, isSubagentRecord, userText, type TranscriptUserRow } from './transcript-roles.js'
import { taskNotificationContent } from './task-notification.js'

export type ConversationRecordKind = 'human' | 'assistant' | 'action' | 'tool' | 'thought' | 'task' | 'teammate' | 'system'
export interface ConversationRecord extends TranscriptUserRow {
  uuid?: string
  isApiErrorMessage?: boolean
  model?: unknown
  message?: { id?: string; content?: unknown; model?: unknown }
  content?: unknown
  attachment?: { type?: string; prompt?: unknown; [key: string]: unknown }
}

const noiseTags = 'local-command-caveat|system-reminder|environment[_-]details|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|command-message|command-args|command-name|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|bash-exit-code|system-note'
const noise = new RegExp(`<(${noiseTags})[\\s>][\\s\\S]*?<\\/\\1>`, 'g')

export function conversationContent(row: ConversationRecord): unknown {
  return row.type === 'attachment' && row.attachment?.type === 'queued_command' ? row.attachment.prompt
    : row.type === 'system' ? row.content ?? row.message?.content : row.message?.content
}

/** A message delivered inside a running turn is an attachment that carries its
 *  own provenance: read it as the user record it stands for. */
export function asUserRecord(row: ConversationRecord): ConversationRecord {
  if (row.type !== 'attachment' || row.attachment?.type !== 'queued_command') return row
  const { prompt, origin, isMeta } = row.attachment
  return {
    ...row, type: 'user', message: { content: prompt },
    origin: row.origin ?? origin, isMeta: row.isMeta || isMeta === true,
  }
}

/** Text addressed to the reader, excluding model-only envelopes. */
export function conversationText(row: ConversationRecord): string {
  return readerText(userText(conversationContent(row)).trim())
}

function readerText(text: string): string {
  if (SYNTHETIC_USER_TEXTS.has(text) || text.startsWith('Base directory for this skill:') || text.startsWith('Unknown command:')) return ''
  return text.replace(noise, '').trim()
}

// Counting, folding and trimming revisit the same records. Only plain text
// with no provenance flags depends on just the role and text. Check both
// even on an identity hit: a stream can change a text block in place.
const plainKinds = new WeakMap<ConversationRecord, { role: string; text: string; kind: ConversationRecordKind }>()

export function conversationRecordKind(row: ConversationRecord): ConversationRecordKind {
  const role = row.type
  if ((role !== 'user' && role !== 'assistant') || row.origin || row.isMeta ||
      row.isCompactSummary || row.isVisibleInTranscriptOnly || isSubagentRecord(row)) return classify(row)
  const content = row.message?.content
  const text = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text'
    ? content[0].text : content
  if (typeof text !== 'string') return classify(row)
  const hit = plainKinds.get(row)
  if (hit && hit.role === role && hit.text === text) return hit.kind
  const kind = classify(row)
  plainKinds.set(row, { role, text, kind })
  return kind
}

/** One engine-neutral definition for folding and message counts. Structural
 * provenance wins over text; only dedicated service envelopes are recognised. */
function classify(row: ConversationRecord): ConversationRecordKind {
  const content = conversationContent(row)
  const text = userText(content).trim()
  if (taskNotificationContent(content) !== null) return 'task'
  const delivered = asUserRecord(row)
  const peer = (delivered.origin as { kind?: unknown } | null | undefined)?.kind === 'peer'
  if (peer || isPeerEnvelope(text) || isSubagentRecord(row)) return 'teammate'
  const blocks = Array.isArray(content) ? content : []
  if (blocks.some(b => b?.type === 'tool_result')) return 'tool'
  if (isMainChatUserEntry(delivered) && (readerText(text) || blocks.some(b => b?.type === 'image'))) return 'human'
  if (row.type === 'assistant' && !row.isMeta && !row.isVisibleInTranscriptOnly) {
    if (readerText(text)) return 'assistant'
    if (blocks.some(b => b?.type === 'tool_use' && /(?:^|__)(AskUserQuestion|ExitPlanMode|ShowWidget)$/.test(String(b.name)))) return 'action'
    if (blocks.some(b => b?.type === 'tool_use')) return 'tool'
    if (blocks.some(b => b?.type === 'thinking' || b?.type === 'redacted_thinking')) return 'thought'
  }
  return 'system'
}

/** Keep notices visible in the transcript, but do not count them as model replies. */
export function isAssistantNotice(row: ConversationRecord): boolean {
  return row.type === 'assistant' &&
    (row.isApiErrorMessage === true || row.model === '<synthetic>' || row.message?.model === '<synthetic>')
}

export function isConversationMessage(row: ConversationRecord): boolean {
  if (isAssistantNotice(row)) return false
  const kind = conversationRecordKind(row)
  return kind === 'human' || kind === 'assistant'
}
