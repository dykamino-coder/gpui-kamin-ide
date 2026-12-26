// How a transcript says that the person stopped the turn, and that a new turn
// began after it. Claude Code writes a user row of its own for the stop;
// ChatGPT and Antigravity get a system note from Bridge.
import { conversationRecordKind, type ConversationRecord } from './conversation-records.js'

const CLAUDE = new Set(['[Request interrupted by user]', '[Request interrupted by user for tool use]'])
const NOTE = 'Interrupted by user'

function firstText(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return content.trim()
  const block = Array.isArray(content) ? content.find((one) => one?.type === 'text') : undefined
  return typeof block?.text === 'string' ? block.text.trim() : ''
}

function saysStopped(row: ConversationRecord): boolean {
  return row.type === 'system' ? row.content === NOTE : row.type === 'user' && CLAUDE.has(firstText(row.message))
}

export interface TurnBounds {
  /** The rows say that the person stopped the turn. */
  stopped: boolean
  /** A new turn began: after that stop, or, without one, somewhere in the rows. */
  started: boolean
  /** The newest answer is the last of its turn: the engine finished it itself. */
  finished?: boolean
}

/** The engine's own word that nothing of the turn follows this answer. */
function lastAnswer(row: ConversationRecord): boolean {
  const reason = (row.message as { stop_reason?: unknown } | undefined)?.stop_reason
  return typeof reason === 'string' && reason !== '' && reason !== 'tool_use' && reason !== 'pause_turn'
}

/** What the newest rows say of the turns of the main chat. */
export function turnBounds(rows: readonly object[]): TurnBounds {
  let asked = false, answered = false, finished = false
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as ConversationRecord & { isSidechain?: unknown }
    if (row.isSidechain) continue
    // An answer after the stop is of a turn that needed no message (a finished
    // task woke the chat). Without the stop it can be the end of the same turn.
    if (saysStopped(row)) return { stopped: true, started: asked || answered, finished }
    if (row.type === 'assistant') {
      finished ||= !answered && lastAnswer(row)
      answered = true
    } else if (conversationRecordKind(row) === 'human') asked = true
  }
  return { stopped: false, started: asked, finished }
}
