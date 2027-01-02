import { isMainChatUserEntry, type TranscriptUserRow } from './transcript-roles.js'
import { isSyntheticUserText } from './transcript-noise.js'

const TAGS = 'command-name|command-args|command-message|local-command-caveat|local-command-stdout|local-command-stderr|system-reminder|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|user_message|environment[_-]details|antml:thinking|error-details|bash-input|bash-stdout|bash-stderr|system-note|plugin-monitor-notification|teammate-message|agent-message|cross-session-message'
const OPENING = new RegExp(`^\\s*<(?:${TAGS})[\\s>]`, 'i')
const ELEMENT = new RegExp(`<(${TAGS})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, 'gi')

/** A text that is the CLI's own markup and nothing else. A question, a file or
 *  a command output that contains such a tag is text: drawn as markup, it would
 *  show the tag's content and lose every other word. */
export function hasCliXmlTags(text: string): boolean {
  return OPENING.test(text) && !text.replace(ELEMENT, '').trim()
}

export const PROMPT_LIMIT = 100

export interface EarlierPrompts {
  before: number
  texts: string[]
}

/** Without the paths of the attached files, one in each of the last lines. */
function withoutFiles(text: string, files = 0): string {
  for (; files > 0 && text; files--) text = text.slice(0, Math.max(0, text.lastIndexOf('\n'))).trimEnd()
  return text
}

/** The same bounded ring on either side of a history page. Older pages that
 * have since reached the reader must not be counted a second time. */
export function inputPrompts(entries: readonly (TranscriptUserRow & { _pos?: number; attachmentKinds?: readonly unknown[] })[], earlier?: EarlierPrompts, end = entries.length) {
  const history = earlier?.texts.slice() ?? []
  let count = history.length
  let commandBody = false
  for (let i = 0; i < end; i++) {
    const entry = entries[i]!
    if (earlier && entry._pos !== undefined && entry._pos < earlier.before) continue
    if (entry.type !== 'user' || entry.isSidechain || entry.isCompactSummary) continue
    if (entry.isMeta) {
      // A slash command's expansion can itself be a metadata row.
      commandBody = false
      continue
    }
    const content = entry.message?.content
    let text = ''
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      if (content.some(b => b.type === 'tool_result')) continue
      for (const b of content) if (b.type === 'text' && b.text) text += (text ? '\n' : '') + b.text
    }
    const clean = text.trim()
    if (!clean || !isMainChatUserEntry(entry)) continue
    if (clean.includes('<local-command-caveat>') && !clean.includes('<command-name>')) continue
    if (commandBody) { commandBody = false; continue }
    if (/<command-name>/i.test(clean)) { commandBody = true; continue }
    if (hasCliXmlTags(clean) || isSyntheticUserText(clean) || /<file-history-snapshot[\s>]/i.test(clean) ||
      clean.startsWith('[Request interrupted') || clean.startsWith('Unknown command:') ||
      clean.startsWith('Base directory for this skill:')) continue
    // Keep literal HTML, generics and comparisons intact. Bound temporary
    // storage even when the transcript contains thousands of prompts.
    const words = withoutFiles(clean, entry.attachmentKinds?.length)
    if (!words || (count && history[(count - 1) % PROMPT_LIMIT] === words)) continue
    history[count++ % PROMPT_LIMIT] = words
  }
  const head = count > PROMPT_LIMIT ? count % PROMPT_LIMIT : 0
  return { texts: head ? history.slice(head).concat(history.slice(0, head)) : history, commandBody }
}
