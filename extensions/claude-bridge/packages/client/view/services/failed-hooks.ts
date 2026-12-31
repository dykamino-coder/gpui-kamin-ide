// Claude's CLI records a hook that failed or ran out of time, and the server of
// Bridge says the same with the name of the hook, once in a session. The chat
// tells each failure once, always in the words of the server.
import type { ChatRow } from '../chat-row.js'

const WENT_ON: Record<string, string> = {
  PreToolUse: 'the tool call went on without this check.',
  PostToolUse: 'the tool result went on without this check.',
}
/** The server writes its line as soon as it reads the record. */
const NEAR = 4

interface Failure { type?: unknown; hookEvent?: unknown; stderr?: unknown; timedOut?: unknown }

function failureOf(row: ChatRow): (Failure & { hookEvent: string }) | undefined {
  const it = row.type === 'attachment' ? row.attachment as Failure | undefined : undefined
  if (typeof it?.hookEvent !== 'string') return
  if (it.type === 'hook_non_blocking_error' || (it.type === 'hook_cancelled' && it.timedOut)) return it as Failure & { hookEvent: string }
}

const saidBy = (row: ChatRow, event: string): boolean =>
  row.type === 'system' && row.level === 'warning' && typeof row.content === 'string' && row.content.startsWith(`Hook ${event} (`)

/** The rows with each failure of a hook as one warning. */
export function tellFailedHooks(rows: ChatRow[]): ChatRow[] {
  if (!rows.some(failureOf)) return rows
  return rows.flatMap((row, at) => {
    const failure = failureOf(row)
    if (!failure) return row
    const { hookEvent: event, stderr, timedOut } = failure
    if (rows.slice(at + 1, at + 1 + NEAR).some(next => saidBy(next, event))) return []
    const why = typeof stderr === 'string' ? stderr.replace(/^Failed with non-blocking status code:\s*/, '').trim().slice(0, 400) : ''
    const { attachment: _, ...rest } = row
    return {
      ...rest, type: 'system', level: 'warning',
      content: `Hook ${event} (a hook) ${timedOut ? 'timed out' : 'failed'}: ${why ? why + ': ' : ''}${WENT_ON[event] ?? 'the chat went on without it.'}`,
    } as ChatRow
  })
}
