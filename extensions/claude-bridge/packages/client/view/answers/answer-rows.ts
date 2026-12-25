// The CLI stores an answer as one row per content block. The client library
// joins them (the same assembler answers BridgeSession.ask()); a chat adds only
// its display of each block: the thinking duration.
import * as parts from '../../session/assistant-parts.js'
import type { ChatRow } from '../chat-row.js'
import { contentWithThinkingDuration } from '../thinking-duration.js'

/** `incoming` joined to the row of its answer. */
export function joinAnswer(target: ChatRow, incoming: ChatRow): ChatRow {
  return parts.mergeAssistantEntry(target, incoming, contentWithThinkingDuration)
}

/** A stored batch with the rows of each answer joined, as `mergeRows` leaves them. */
export function joinAnswers(rows: ChatRow[]): ChatRow[] {
  return parts.foldAssistantEntries(rows, contentWithThinkingDuration)
}

/** One answer of its stored rows. */
export function answerOf(rows: ChatRow[]): ChatRow {
  return parts.foldAssistantParts(rows, contentWithThinkingDuration)
}
