// Row predicates and timing of the turn-steps fold (turn-steps.ts): which row
// starts a turn, which is a step, which stays in view, and the times and the
// one-line label read from rows. Engine-neutral: every engine's rows arrive in
// the same projected shape.

import type { ChatBlock, ChatRow } from './chat-row.js'
import { isCommandAnswer } from './cli-command-merge.js'
import { isReaderTool } from './reader-tools.js'
import { isToolResultEntry, prettyToolName } from './row-kinds.js'
import { conversationRecordKind } from '../session/conversation-records.js'
import { recordTime as timeOf } from '../session/order-entries.js'
import { promptEnding } from '@kamin/bridge-submissions'
import { turnEndNotice } from './turn-end-notice.js'
import type { WorkPauses } from './turn-work-pauses.js'

export function blocks(entry: ChatRow): ChatBlock[] {
  const content = entry.message?.content
  return Array.isArray(content) ? (content as ChatBlock[]) : []
}

/** Every row the entry stands for (a tool burst holds its members). */
export function members(entry: ChatRow): ChatRow[] {
  return entry.type === 'tool_group' && Array.isArray(entry._groupEntries) ? entry._groupEntries : [entry]
}

/** Original stamps survive assembly of several records of one API message. */
export function timedMembers(entry: ChatRow): ChatRow[] {
  if (entry.type !== 'tool_group' || !Array.isArray(entry._groupEntries)) return entry.__assistantParts ?? [entry]
  const group = entry._groupEntries
  if (!group.some(row => row.__assistantParts)) return group
  return group.flatMap(row => row.__assistantParts ?? [row])
}

export function toolUses(entry: ChatRow): ChatBlock[] {
  return members(entry).flatMap((row) => (row.type === 'assistant' ? blocks(row).filter((b) => b.type === 'tool_use') : []))
}

/** A message the person typed, which starts a turn. */
export function isPromptRow(entry: ChatRow): boolean {
  // The turn boundary pass visits every row. Leave assistant text for the step pass.
  return (entry.type === 'user' || entry.type === 'attachment') && conversationRecordKind(entry) === 'human'
}

/** A row that stays in view: it is not a step even inside a turn. */
export function staysOut(entry: ChatRow): boolean {
  if (entry.type === 'history_gap') return true
  const kind = conversationRecordKind(entry)
  if (entry.__streaming !== undefined && kind !== 'thought' && kind !== 'tool') return true
  if (kind === 'human' || kind === 'assistant' || kind === 'action') return true
  // An engine error that ended the turn is its last word (contracts turn-end-notice.ts).
  if (turnEndNotice(entry)) return true
  if (isCommandAnswer(entry)) return true
  // Why a message got no answer, or did not stay in the chat.
  if (promptEnding(entry)) return true
  // The end of a compaction: what the person waited for, with its saving.
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') return true
  // Bridge's word on a hook that broke: a call it stopped looks broken itself.
  if (entry.type === 'system' && entry.level === 'warning' && !entry.subtype) return true
  // A model may verify the generated picture with another tool before answering.
  if (entry.type === 'assistant' && blocks(entry).some(b => b.type === 'image' || b.type === 'attachment')) return true
  return toolUses(entry).some(isReaderTool)
}

/** A row that is one of the turn's steps (work between prompt and answer). */
export function isStep(entry: ChatRow): boolean {
  return !staysOut(entry)
}

/** What the fold counts as a system event (service-counts.ts), whatever record
 *  type the engine stored it in: the same classifier decides both. */
export function isSystemRow(entry: ChatRow): boolean {
  return entry.type !== 'tool_group' && conversationRecordKind(entry) === 'system'
}

/** A row of the model's thinking only: no text for the reader, no tool call. */
export function isThinkingOnly(entry: ChatRow): boolean {
  if (entry.type !== 'assistant') return false
  const kinds = blocks(entry).map((b) => b.type)
  return kinds.includes('thinking') && !kinds.some((kind) => kind === 'text' || kind === 'tool_use')
}

/** The agent's own work: its messages, tool results and an error that ended
 *  the turn. A typed command or bookkeeping after the answer is not work. */
export function agentRow(row: ChatRow): boolean {
  if (row.type === 'assistant') return true
  if (row.type === 'user') return isToolResultEntry(row)
  return row.type === 'system' && row.subtype === 'api_error'
}

export function latestTime(rows: readonly ChatRow[]): number | undefined {
  let latest: number | undefined
  for (const row of rows) {
    for (const member of timedMembers(row)) {
      if (!agentRow(member)) continue
      const at = timeOf(member)
      if (at !== undefined && (latest === undefined || at > latest)) latest = at
    }
  }
  return latest
}

/** Tools that wait on the person: their call runs until the person answers,
 *  or until an Escape or the next message cancels it and stamps its result. */
const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

/** How long a Bridge tool waited for the person's permission before it ran:
 *  its MCP result's `_meta`, which the CLI keeps on the result row. The other
 *  engines keep no such mark: their rows carry the waits (`userWaits`). */
const PERMISSION_WAIT = 'bridge/userWaitMs'

function permissionWait(row: ChatRow): number | undefined {
  const meta = (row as { mcpMeta?: { _meta?: Record<string, unknown> } }).mcpMeta?._meta
  const ms = meta?.[PERMISSION_WAIT]
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined
}

/** When a tool call was answered, and how long it had waited for a permission. */
export interface ToolAnswer { at?: number | undefined; permission?: number | undefined }

/** The answers a record carries, by the id of their call. */
export function toolAnswers(row: ChatRow, into: Map<string, ToolAnswer>): void {
  for (const block of blocks(row)) {
    if (block.type === 'tool_result' && block.tool_use_id)
      into.set(block.tool_use_id, { at: timeOf(row), permission: permissionWait(row) })
  }
}

/** Total length of the intervals, overlaps counted once. */
function covered(spans: Array<[number, number]>): number {
  let total = 0
  let end = -Infinity
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue
    total += to - Math.max(from, end)
    end = to
  }
  return total
}

/** The turn's waits on the person: closed ones summed (a question or a plan
 *  open until answered, a permission a tool waited for; overlaps once), and
 *  the start of one still open. */
export function turnTiming(rows: readonly ChatRow[], pauses: WorkPauses) {
  let cursor: number | undefined
  let end: number | undefined
  const calls = new Map<string, { at: number | undefined; waiting: boolean }>()
  const spans: Array<[number, number]> = pauses.spans.map(([from, to]) => [from, to])
  for (const row of rows) {
    for (const member of timedMembers(row)) {
      const at = timeOf(member)
      for (const [from, to] of member.userWaits ?? []) spans.push([from, to])
      if (at !== undefined && agentRow(member)) {
        if (cursor === undefined || at < cursor) cursor = at
        if (end === undefined || at > end) end = at
      }
      for (const block of blocks(member)) {
        if (block.type === 'tool_use' && block.id)
          calls.set(block.id, { at, waiting: WAITING_TOOLS.has(prettyToolName(block.name ?? '')) })
      }
    }
  }
  let waitingSince: number | undefined
  for (const [id, call] of calls) {
    if (call.at === undefined) continue
    const result = pauses.answers.get(id)
    if (!result) {
      if (call.waiting) waitingSince = Math.min(waitingSince ?? call.at, call.at)
      continue
    }
    if (result.at === undefined || result.at <= call.at) continue
    // The person is asked as the call starts; the tool runs after the answer.
    if (call.waiting) spans.push([call.at, result.at])
    else if (result.permission) spans.push([call.at, Math.min(result.at, call.at + result.permission)])
  }
  // A running block (`live`) counts to the first wait still open: one the rows
  // show, or a card asked after the last row (`asked`). Closed waits after
  // that moment are outside of what it counts.
  const waits = (from = -Infinity, to = Infinity, live = false, asked?: number) => {
    const row = waitingSince !== undefined && waitingSince <= to ? waitingSince : Infinity
    const since = live ? Math.min(row, asked ?? Infinity) : row
    const open = since < Infinity ? Math.max(from, since) : undefined
    const end = live ? open ?? Infinity : to
    const waitMs = covered(spans.map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, end)]).filter(([a, b]) => b > a))
    return { ...(waitMs ? { waitMs } : {}), ...(open !== undefined ? { waitingSince: open } : {}) }
  }
  return { cursor, end, waits }
}

/** The collapsed status names the tool. Arguments stay in expanded details. */
export function stepLabel(rows: readonly ChatRow[]): string {
  for (let i = rows.length - 1; i >= 0; i--) {
    const uses = toolUses(rows[i]!)
    const last = uses[uses.length - 1]
    if (last) return prettyToolName(last.name ?? 'tool')
    const kinds = blocks(rows[i]!).map((b) => b.type)
    if (kinds.includes('text')) return 'writing'
    if (kinds.includes('thinking')) return 'thinking'
  }
  return 'working'
}

/** "worked 3 min 12 s" from milliseconds. */
export function workedText(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours} h ${minutes} min`
  if (minutes > 0) return `${minutes} min ${seconds} s`
  return `${seconds} s`
}
