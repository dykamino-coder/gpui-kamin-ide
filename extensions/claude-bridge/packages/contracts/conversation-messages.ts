/** Conversation badge counts speech, independently of tool folding and history paging. */
interface Row {
  type?: string
  uuid?: string
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  isVisibleInTranscriptOnly?: boolean
  agentId?: unknown
  origin?: unknown
  message?: { id?: string; content?: unknown }
}
const synthetic = new Set([
  '[Request interrupted by user]', '[Request interrupted by user for tool use]',
  '[Skipped by user]', 'No response requested.', '(no content)',
  '[Tool result missing due to internal error]',
])
const noiseTag = '(?:local-command-caveat|system-reminder|environment[_-]details|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|command-message|command-args|command-name|local-command-stdout|local-command-stderr)'
const noise = new RegExp(`<${noiseTag}[\\s>][\\s\\S]*?<\\/${noiseTag}>`, 'g')
const peer = /^(?:<teammate-message[\s>]|<cross-session-message[\s>]|Another Claude session sent a message)/
const task = /^MCP task \S+ \([^)]+\) (?:completed|failed|stopped|running)\.?$/

export function isConversationMessage(entry: Row): boolean {
  if (entry.type !== 'user' && entry.type !== 'assistant') return false
  if (entry.isSidechain || entry.agentId || entry.isMeta || entry.isCompactSummary || entry.isVisibleInTranscriptOnly) return false
  const kind = (entry.origin as { kind?: unknown } | undefined)?.kind
  if (entry.type === 'user' && kind !== undefined && kind !== 'human' && kind !== 'user') return false
  const content = entry.message?.content
  const blocks = Array.isArray(content) ? content as { type?: string; text?: string }[] : []
  if (entry.type === 'user' && blocks.some(b => b.type === 'tool_result')) return false
  const text = (typeof content === 'string' ? content
    : blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')).trim()
  if (synthetic.has(text) || peer.test(text) || task.test(text)) return false
  if (/^<task-notification[\s>]/.test(text)) return false
  if (text.startsWith('Base directory for this skill:')) return false
  const speech = text.replace(noise, '').trim()
  // Image-only human requests are messages too; tool/thinking-only answers are not.
  return speech.length > 0 || (entry.type === 'user' && blocks.some(b => b.type === 'image'))
}

/** A raw transcript can contain several records for the same assistant answer. */
export class ConversationMessageCounter {
  private seen = new Set<string>()

  add(entry: Row): number {
    if (!isConversationMessage(entry)) return 0
    const id = entry.type === 'assistant' ? entry.message?.id ?? entry.uuid : entry.uuid
    const key = id ? `${entry.type}:${id}` : undefined
    if (key && this.seen.has(key)) return 0
    if (key) this.seen.add(key)
    return 1
  }

  clone(): ConversationMessageCounter {
    const copy = new ConversationMessageCounter()
    copy.seen = new Set(this.seen)
    return copy
  }
}

export function countConversationMessages(entries: readonly Row[]): number {
  const counter = new ConversationMessageCounter()
  return entries.reduce((total, entry) => total + counter.add(entry), 0)
}
