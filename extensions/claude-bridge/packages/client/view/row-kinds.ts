// What a stored row is to the reader of a chat: which rows draw something, which
// carry tool calls or their results, and which only the model reads.
import { SYNTHETIC_USER_TEXTS } from '../session/transcript-noise.js'
import type { ChatBlock, ChatRow } from './chat-row.js'
import { assistantBlockDraws } from './entry-draws.js'

/** The kinds of rows a chat draws; unknown CLI telemetry draws no row. */
export const RENDERABLE_ENTRY_TYPES: ReadonlySet<string> = new Set([
  'user', 'assistant', 'system', 'attachment', 'tool_group',
])

/** Does an `attachment` row actually DRAW anything?
 *
 *  Most attachments are housekeeping only the model sees (task_reminder,
 *  hook_non_blocking_error, deferred tool lists, …). Exactly two are
 *  user-visible — and only when they carry their payload: a queued_command with
 *  a non-blank prompt, an edited_text_file with a filename. JsonlEntry returns
 *  null for everything else.
 *
 *  This predicate existed in FOUR places and one of them had drifted: the burst
 *  continuer in groupConsecutiveToolCalls checked only `att.type`, so an empty
 *  queued_command read as visible, ENDED the tool burst, and drew nothing — one
 *  burst rendered as two. One definition now; the others call it.
 */
export function isVisibleAttachment(entry: ChatRow): boolean {
  const att = (entry as { attachment?: { type?: string; prompt?: unknown; filename?: unknown } }).attachment
  if (att?.type === 'queued_command') return typeof att.prompt === 'string' && att.prompt.trim().length > 0
  if (att?.type === 'edited_text_file') return typeof att.filename === 'string'
  return false
}

export function isToolResultEntry(entry: ChatRow): boolean {
  const content = entry.message?.content
  if (!Array.isArray(content)) return false
  return (content as ChatBlock[]).some((block) => block.type === 'tool_result')
}

/**
 * True when an assistant entry is "tool-only" — contains at least one
 * tool_use block and no visible text or thinking. These are the entries
 * that the UI pipeline usually renders as the small blue/green "🔧 Tool"
 * pills, and they're the cluttery ones the user wants to collapse into
 * a single group block.
 */
export function isToolOnlyAssistantEntry(entry: ChatRow): boolean {
  if (entry.type !== 'assistant') return false
  const content = entry.message?.content
  if (!Array.isArray(content)) return false
  let hasTool = false
  for (const b of content as ChatBlock[]) {
    if (b.type === 'tool_use') { hasTool = true; continue }
    if (assistantBlockDraws(b)) return false
  }
  return hasTool
}

/** Extract tool_use names from an assistant entry (for tallying). */
export function toolNamesInEntry(entry: ChatRow): string[] {
  const content = entry.message?.content
  if (!Array.isArray(content)) return []
  const names: string[] = []
  for (const b of content as ChatBlock[]) {
    if (b.type === 'tool_use' && typeof b.name === 'string') {
      names.push(b.name)
    }
  }
  return names
}

// Avoid hashing entire long answers for a handful of short placeholders.
const maxSyntheticLength = Math.max(...Array.from(SYNTHETIC_USER_TEXTS, s => s.length))
/** CLI-synthesised prefixes after a rejection or plan change. */
export const SYNTHETIC_USER_PREFIXES: readonly string[] = [
  "The user doesn't want to take this action right now.",
  "The user doesn't want to proceed with this tool use.",
  'Permission for this tool use was denied.',
  'Permission to use ', // AUTO_REJECT_MESSAGE / DONT_ASK_REJECT_MESSAGE
  'The agent proposed a plan that was rejected by the user.',
]
export function isSyntheticUserText(raw: string): boolean {
  const t = raw.trim()
  if (!t) return false
  if (SYNTHETIC_USER_TEXTS.has(t)) return true
  for (const p of SYNTHETIC_USER_PREFIXES) if (t.startsWith(p)) return true
  return false
}

export function isInvisibleAssistantEntry(entry: ChatRow): boolean {
  if (entry.type !== 'assistant') return false
  const content = entry.message?.content
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) && content.every(b => b.type === 'text') ? content.map(b => b.text ?? '') : []
  if (texts.some(t => t.trim()) && texts.every(t => !t.trim() || (t.trim().length <= maxSyntheticLength && SYNTHETIC_USER_TEXTS.has(t.trim())))) return true
  if (entry.__streaming === true) return false // Empty live stubs can still receive real content.
  if (!Array.isArray(content)) return false
  for (const block of content) {
    if (block.type === 'text' && block.text) {
      const text = block.text.trim()
      if (text && (text.length > maxSyntheticLength || !SYNTHETIC_USER_TEXTS.has(text))) return false
    } else if (assistantBlockDraws(block)) return false
  }
  return true
}

/** Module level: a literal in the function made this large expression again at every call. */
const NOISE_TAGS = /<(?:local-command-caveat|system-reminder|environment[_-]details|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|command-message|command-args|command-name|local-command-stdout|local-command-stderr)[\s>][\s\S]*?<\/(?:local-command-caveat|system-reminder|environment[_-]details|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|command-message|command-args|command-name|local-command-stdout|local-command-stderr)>/g

export function isCaveatOnlyEntry(entry: ChatRow): boolean {
  // Returns true for user entries that contain only noise wrappers (local
  // command caveats, system-reminder blocks, environment_details, etc.) — the
  // model reads them but they clutter the chat log.
  // ALSO catches Skill bodies: CLI re-injects SKILL.md content as a synthetic
  // user turn starting with "Base directory for this skill: …" — same logical
  // role as tool_result; folds into the tool burst.
  const check = (text: string): boolean => {
    const trimmed = text.trim()
    if (trimmed.startsWith('Base directory for this skill:')) return true
    const stripped = text.replace(NOISE_TAGS, '').trim()
    return stripped === '' && /<(?:local-command-caveat|system-reminder|environment[_-]details|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|command-)/i.test(text)
  }
  const content = entry.message?.content
  if (typeof content === 'string') return check(content)
  if (Array.isArray(content)) {
    const joined = (content as ChatBlock[]).filter((b) => b.type === 'text').map((b) => b.text || '').join('')
    return check(joined)
  }
  return false
}

const MCP_PREFIX = 'mcp__'

/** `mcp__<server>__<tool>` → `<tool>`. Split on the `__` SEPARATOR, not on the
 *  first underscore, so a server named `my_server` doesn't eat half the tool
 *  name. Shared by both tool-group renderers — it used to be copy-pasted into
 *  each, with the offset written as `MCP_PREFIX.length` in one and a bare `5`
 *  in the other. */
export function prettyToolName(name: string): string {
  const idx = name.indexOf('__', MCP_PREFIX.length)
  return name.startsWith(MCP_PREFIX) && idx > MCP_PREFIX.length ? name.slice(idx + 2) : name
}
