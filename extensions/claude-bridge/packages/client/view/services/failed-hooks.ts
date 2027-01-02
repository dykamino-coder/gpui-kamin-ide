// Claude's CLI records a hook that failed or ran out of time, and the server of
// Bridge says the same with the name of the hook, once in a session. The chat
// tells each failure once, always in the words of the server.
import type { ChatRow } from '../chat-row.js'

const WENT_ON: Record<string, string> = {
  PreToolUse: 'the tool call went on without this check.',
  PostToolUse: 'the tool result went on without this check.',
}
/** A line of a server that does not name the record stands close below it. */
const NEAR = 4

interface Failure { type?: unknown; hookEvent?: unknown; stderr?: unknown; timedOut?: unknown }

function failureOf(row: ChatRow): (Failure & { hookEvent: string }) | undefined {
  const it = row.type === 'attachment' ? row.attachment as Failure | undefined : undefined
  if (typeof it?.hookEvent !== 'string') return
  if (it.type === 'hook_non_blocking_error' || (it.type === 'hook_cancelled' && it.timedOut)) return it as Failure & { hookEvent: string }
}

const warns = (row: ChatRow, event: string): boolean =>
  row.type === 'system' && row.level === 'warning' && typeof row.content === 'string' && row.content.startsWith(`Hook ${event} (`)

/** A line of the server that does not say which record it is about. */
const unnamed = (row: ChatRow, event: string): boolean => row.hookRecord === undefined && warns(row, event)

/** Every start of the session writes its failure again. Until something is said the last one stands for all. */
function lastStartFailures(rows: ChatRow[]): ChatRow[] {
  const below = new Set<unknown>()
  const again = new Set<ChatRow>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.type === 'assistant' || (row.type === 'user' && !row.isMeta)) below.clear()
    else if (warns(row, 'SessionStart')) {
      if (below.has(row.content)) again.add(row)
      below.add(row.content)
    }
  }
  return again.size ? rows.filter(row => !again.has(row)) : rows
}

/** The rows with each failure of a hook as one warning. */
export const tellFailedHooks = (rows: ChatRow[]): ChatRow[] => lastStartFailures(inOneVoice(rows))

function inOneVoice(rows: ChatRow[]): ChatRow[] {
  if (!rows.some(failureOf)) return rows
  const told = new Set(rows.flatMap(row => typeof row.hookRecord === 'string' ? [row.hookRecord] : []))
  return rows.flatMap((row, at) => {
    const failure = failureOf(row)
    if (!failure) return row
    const { hookEvent: event, stderr, timedOut } = failure
    if (told.has(row.uuid as string) || rows.slice(at + 1, at + 1 + NEAR).some(next => unnamed(next, event))) return []
    const why = typeof stderr === 'string' ? stderr.replace(/^Failed with non-blocking status code:\s*/, '').trim().slice(0, 400) : ''
    const { attachment: _, ...rest } = row
    return {
      ...rest, type: 'system', level: 'warning',
      content: `Hook ${event} (a hook) ${timedOut ? 'timed out' : 'failed'}: ${why ? why + ': ' : ''}${WENT_ON[event] ?? 'the chat went on without it.'}`,
    } as ChatRow
  })
}
