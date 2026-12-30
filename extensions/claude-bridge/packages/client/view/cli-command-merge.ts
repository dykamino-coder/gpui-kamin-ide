// A CLI slash command is stored as several rows: the echo (`<command-name>`)
// and, for a local command, its output (`<local-command-stdout>` or stderr).
// The chat shows them as one block.
//
// Only the command's own output rows join the block. They share the echo's
// `promptId`. Rows without prompt ids (older CLIs) join only when they are
// output tags. A message the user sends right after a command used to be
// swallowed too: the block draws only the command tags, so the message
// disappeared (live 1.0.164, a message right after Bridge's `/model`).
//
// A local command never reaches the model (the CLI says so in its caveat).
// Its block is therefore a system line, not a user message.
//
// A command from a file or a skill is a message: the CLI stores the echo and
// then, as a service row with the same `promptId`, the text it stands for. The
// chat shows what the person typed, and leaves that text among the steps.
import type { ChatRow, ChatBlock } from './chat-row.js'

const COMMAND = /<command-name>/i
const OUTPUT_ONLY = /^\s*(?:<(local-command-stdout|local-command-stderr)>[\s\S]*?<\/\1>\s*)+$/i
const LOCAL_OUTPUT = /<local-command-(?:stdout|stderr)>/i
const WINDOW_MS = 2000

function entryText(entry: ChatRow): string {
  // System entries store content directly, user/assistant in message.content
  if (entry.type === 'system' && typeof entry.content === 'string') return entry.content
  const content = entry.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return (content as ChatBlock[])
      .filter((b) => b.type === 'text')
      .map((b) => b.text || '')
      .join('\n')
  }
  return ''
}

const promptIdOf = (entry: ChatRow): string | undefined => {
  const id = (entry as { promptId?: unknown }).promptId
  return typeof id === 'string' && id ? id : undefined
}

/** Whether `next` is the text that the command of `head` stands for. */
function isExpansionOf(head: ChatRow, next: ChatRow | undefined): boolean {
  if (head.type !== 'user' || next?.type !== 'user' || next.isMeta !== true) return false
  const id = promptIdOf(head)
  return id !== undefined && id === promptIdOf(next) && !LOCAL_OUTPUT.test(entryText(next))
}

/** The command as the person typed it. */
function typedCommand(text: string): string {
  const part = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(text)?.[1]?.trim() ?? ''
  return `${part('command-name')} ${part('command-args')}`.trim()
}

/** Whether `next` is output of the command row `head`. */
function isOutputOf(head: ChatRow, next: ChatRow, nextText: string): boolean {
  if (next.type !== head.type || !nextText || COMMAND.test(nextText)) return false
  if (head.timestamp && next.timestamp) {
    const diff = Math.abs(new Date(head.timestamp).getTime() - new Date(next.timestamp).getTime())
    if (diff > WINDOW_MS) return false
  }
  const a = promptIdOf(head)
  const b = promptIdOf(next)
  if (a && b) return a === b
  return OUTPUT_ONLY.test(nextText)
}

/** The server types this one itself when skills change (claude-launch.ts). */
const MAINTENANCE = /<command-name>\s*\/reload-skills\s*</i

/** The echo alone confirms a request, not its outcome. Keep unexpected
 *  output and errors available in the ordinary command renderer. */
export function reloadNotice(text: string): string | undefined {
  if (!MAINTENANCE.test(text) || /<local-command-stderr>\s*[^<\s]/i.test(text)) return
  const output = text.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/i)?.[1]?.trim()
  if (!output) return 'Skill reload requested'
  if (/^Reloaded skills\b/i.test(output)) return 'Skills reloaded'
}
/** The compaction card says the same with its numbers. */
const COMPACTED = /<local-command-stdout>\s*Compacted\b/i

/** The CLI keeps no other record of a command it does not know. */
function isUnknownCommand(entry: ChatRow): boolean {
  return entry.type === 'system' && entry.subtype === 'informational' &&
    typeof entry.content === 'string' && entry.content.startsWith('Unknown command: ')
}

/** Whether the row is the CLI's answer to a command the person ran: it stays in
 *  view like any answer. "Session x was not found" was hidden among the steps. */
export function isCommandAnswer(entry: ChatRow): boolean {
  if (isUnknownCommand(entry)) return true
  if (entry.type !== 'system' || entry.subtype !== 'local_command' || typeof entry.content !== 'string') return false
  const text = entry.content
  return /<local-command-(stdout|stderr)>\s*[^\s<]/i.test(text) && !MAINTENANCE.test(text) && !COMPACTED.test(text)
}

/** Merge each command row with its output rows into a single entry. */
export function mergeConsecutiveCliEntries(entries: ChatRow[]): ChatRow[] {
  if (entries.length === 0) return entries
  const result: ChatRow[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const text = entryText(entry)
    if ((entry.type !== 'user' && entry.type !== 'system') || !text || !COMMAND.test(text)) {
      result.push(entry)
      continue
    }
    if (isExpansionOf(entry, entries[i + 1])) {
      result.push({ ...entry, message: { ...entry.message, content: typedCommand(text) }, _merged: true } as unknown as ChatRow)
      continue
    }
    let merged = text
    while (i + 1 < entries.length) {
      const next = entries[i + 1]!
      const nextText = entryText(next)
      if (!isOutputOf(entry, next, nextText)) break
      merged += '\n' + nextText
      i++
    }
    if (entry.type === 'user' && LOCAL_OUTPUT.test(merged)) {
      const { message: _message, ...rest } = entry as ChatRow & { message?: unknown }
      result.push({ ...rest, type: 'system', subtype: 'local_command', content: merged, _merged: true } as unknown as ChatRow)
    } else if (merged !== text) {
      result.push(
        entry.type === 'system'
          ? ({ ...entry, content: merged, _merged: true } as unknown as ChatRow)
          : ({ ...entry, message: { ...entry.message, content: merged }, _merged: true } as unknown as ChatRow),
      )
    } else result.push(entry)
  }
  return result
}
