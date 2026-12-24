// MessageDisplay for an engine whose hooks Bridge runs. The fact is one for
// every such engine: a record of the chat's journal with assistant text has
// left for the page in the live tail (session-jsonl-wiring.ts). History, a
// preview and a restored or reconnected chat reach the page as replay, which
// only names the current turn, and a record is reported once per chat by its
// id, so a tail that reads a rewritten journal again reports nothing twice.
//
// The call has the form Claude Code gives a run without a terminal: one call
// per message, after it is complete, with the whole text (index 0, final).
import type { PtySession } from '../types/pty'
import { runObservedLifecycle } from './bridge-lifecycle'

/** Message ids remembered per chat: far more than one tail batch repeats. */
const REMEMBERED = 512

interface Shown {
  /** The journal record of the prompt that opened the current turn. */
  turnId?: string
  reported: Set<string>
}
const shown = new WeakMap<PtySession, Shown>()

interface Row {
  type?: unknown
  uuid?: unknown
  engine?: unknown
  isSidechain?: unknown
  message?: { id?: unknown; content?: unknown }
}
type Block = { type?: unknown; text?: unknown } | null

const blocks = (row: Row): Block[] => (Array.isArray(row.message?.content) ? (row.message.content as Block[]) : [])

/** The text of an assistant record; '' for one without text (thinking, a tool call, a picture). */
function assistantText(row: Row): string {
  return blocks(row)
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('')
}

/** A person's prompt, not the tool results the journal also stores as user records. */
function isPrompt(row: Row): boolean {
  const content = row.message?.content
  return typeof content === 'string' || blocks(row).some((block) => block?.type !== 'tool_result')
}

/** Report the assistant messages of a batch the page has just received.
 *  `replay`: history the page receives again (a reconnect) or for the first
 *  time (the journal's discovery, which carries the first prompt of a new
 *  session): it names the current turn but reports no message. */
export function noteDisplayedMessages(
  session: PtySession,
  entries: readonly unknown[],
  replay = false,
  display?: (messageId: string, text: string) => void,
): void {
  let state = shown.get(session)
  if (!state) shown.set(session, (state = { reported: new Set() }))
  for (const entry of entries) {
    const row = (entry ?? {}) as Row
    // The engine's own records only: a multi-engine chat also carries the
    // frozen messages of the engine it switched from.
    if (row.isSidechain === true || row.engine !== session.engine || typeof row.uuid !== 'string') continue
    if (row.type === 'user') {
      if (isPrompt(row)) state.turnId = row.uuid
      continue
    }
    if (replay || row.type !== 'assistant') continue
    const text = assistantText(row)
    if (!text) continue
    // One report per message (an engine may split one into several records);
    // its id is the journal record's, as Claude Code's is no provider id.
    const key = typeof row.message?.id === 'string' && row.message.id ? row.message.id : row.uuid
    if (state.reported.has(key)) continue
    state.reported.add(key)
    if (state.reported.size > REMEMBERED) state.reported.delete(state.reported.values().next().value!)
    const messageId = row.uuid
    void runObservedLifecycle(
      session,
      { event: 'MessageDisplay', turnId: state.turnId, messageId, text },
      display && ((replacement) => display(messageId, replacement)),
    )
  }
}
