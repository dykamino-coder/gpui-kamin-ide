// The end section of the handoff text: what it leaves out, and the tools that
// read it.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineDescriptor } from './engines'
import { bytes } from './handoff-turn'

/** The chat-reading tools the note points at (project-sessions/tools.ts). */
export const HISTORY_TOOLS = [
  'project_session_search',
  'project_session_read',
  'project_session_outline',
  'project_session_brief',
  'project_session_raw',
] as const

export const NOTE_TAG = 'history-note'

export interface LeftOut {
  turns: number
  bytes: number
  from: string | null
  to: string | null
  /** Where the history above starts in the log: line number and entry uuid. */
  line: number | null
  uuid: string | null
}

export const when = (ts: string | null) =>
  ts && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(ts) ? `${ts.slice(0, 16).replace('T', ' ')} UTC` : null

/** The end section: where the joining engine finds what the block leaves out. */
export function historyNote(id: string, engine: AgentEngineId, left: LeftOut | null, delta = false): string {
  const tools = HISTORY_TOOLS.map((t) => `${engineDescriptor(engine).mcpToolPrefix}${t}`)
  const period = left?.from && left.to ? ` from ${left.from} to ${left.to}` : ''
  const omitted = !left
    ? delta
      ? 'Nothing is left out: the history above is everything since your last turn.'
      : 'Nothing is left out: the history above is the whole conversation so far.'
    : left.turns > 0
      ? `Not shown above: ${left.turns} earlier turns (about ${Math.ceil(left.bytes / 1024)} KB)${period}; only the user's requests from them are listed.`
      : `Not shown above: about ${Math.ceil(left.bytes / 1024)} KB cut from the start of the turns above.`
  const plain = [
    `<${NOTE_TAG}>`,
    `Conversation id: ${id}`,
    omitted,
    `Tools that read the whole conversation, as you call them: ${tools.join(', ')}.`,
    `To recall a detail that is not shown here, search for it with session_id "${id}" and read around the hit with from_index instead of guessing.`,
    `</${NOTE_TAG}>`,
  ].join('\n')
  if (!left || left.turns === 0 || left.line === null) return plain
  // With a pointer to where the history above starts. The note keeps the
  // size bound of the plain one (noteBound), so the history keeps its budget
  // and its bytes; a pointer that does not fit drops the uuid, then itself.
  const bound = noteBound(id, engine)
  for (const entry of left.uuid ? [` (entry ${left.uuid})`, ''] : ['']) {
    const text = [
      `<${NOTE_TAG}>`,
      `Conversation id: ${id}`,
      omitted,
      `Chat tools, as you call them: ${tools.join(', ')}.`,
      `Not shown: search session_id "${id}", or read the lines before line ${left.line}${entry} with from_index; never guess.`,
      `</${NOTE_TAG}>`,
    ].join('\n')
    if (bytes(text) <= bound) return text
  }
  return plain
}

/** Largest note for this id and engine (any counts and dates). */
export const noteBound = (id: string, engine: AgentEngineId) =>
  bytes(
    historyNote(id, engine, {
      turns: 99_999_999,
      bytes: 99_999_999 * 1024,
      from: '0000-00-00 00:00 UTC',
      to: '0000-00-00 00:00 UTC',
      line: null,
      uuid: null,
    }),
  )
