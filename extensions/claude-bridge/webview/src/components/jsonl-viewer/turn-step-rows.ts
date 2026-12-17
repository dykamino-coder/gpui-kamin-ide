// Row predicates and timing of the turn-steps fold (turn-steps.ts): which row
// starts a turn, which is a step, which stays in view, and the times and the
// one-line label read from rows. Engine-neutral: every engine's rows arrive in
// the same projected shape.

import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { isCaveatOnlyEntry, isToolResultEntry, isVisibleAttachment, prettyToolName } from './utils'
import { taskNotificationText } from './task-notification'

/** Tools whose rows hold something the reader answers or must see. */
const READER_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'ShowWidget'])

export function blocks(entry: JsonlEntryData): ContentBlock[] {
  const content = entry.message?.content
  return Array.isArray(content) ? (content as ContentBlock[]) : []
}

/** Every row the entry stands for (a tool burst holds its members). */
export function members(entry: JsonlEntryData): JsonlEntryData[] {
  return entry.type === 'tool_group' && Array.isArray(entry._groupEntries) ? entry._groupEntries : [entry]
}

/** Original stamps survive assembly of several records of one API message. */
function timedMembers(entry: JsonlEntryData): JsonlEntryData[] {
  return members(entry).flatMap(row => row.__assistantParts ?? [row])
}

export function toolUses(entry: JsonlEntryData): ContentBlock[] {
  return members(entry).flatMap((row) => (row.type === 'assistant' ? blocks(row).filter((b) => b.type === 'tool_use') : []))
}

/** A message the person typed, which starts a turn. */
export function isPromptRow(entry: JsonlEntryData): boolean {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false
  if (isToolResultEntry(entry) || isCaveatOnlyEntry(entry)) return false
  return taskNotificationText(entry) === null
}

/** A row that stays in view: it is not a step even inside a turn. */
export function staysOut(entry: JsonlEntryData): boolean {
  if (entry.__streaming !== undefined) return true
  if (entry.type === 'attachment') return isVisibleAttachment(entry)
  if (entry.type === 'assistant') {
    const content = entry.message?.content
    if (typeof content === 'string' ? content.trim() : blocks(entry).some(b => b.type === 'text' && b.text?.trim())) return true
  }
  // A model may verify the generated picture with another tool before answering.
  if (entry.type === 'assistant' && blocks(entry).some(b => b.type === 'image' || b.type === 'attachment')) return true
  if (entry.type === 'system') {
    const sub = (entry as { subtype?: string }).subtype
    return sub === 'api_error' || sub === 'compact_boundary' || sub === 'away_summary'
  }
  if (taskNotificationText(entry) !== null) return true
  return toolUses(entry).some((b) => READER_TOOLS.has(prettyToolName(b.name ?? '')))
}

/** A row that is one of the turn's steps (work between prompt and answer). */
export function isStep(entry: JsonlEntryData): boolean {
  if (staysOut(entry)) return false
  if (entry.type === 'tool_group') return true
  if (entry.type === 'user') return isToolResultEntry(entry)
  if (entry.type === 'assistant') return true
  return entry.type === 'system'
}

/** A row of the model's thinking only: no text for the reader, no tool call. */
export function isThinkingOnly(entry: JsonlEntryData): boolean {
  if (entry.type !== 'assistant') return false
  const kinds = blocks(entry).map((b) => b.type)
  return kinds.includes('thinking') && !kinds.some((kind) => kind === 'text' || kind === 'tool_use')
}

export function timeOf(entry: JsonlEntryData): number | undefined {
  const value = Date.parse(String(entry.timestamp ?? ''))
  return Number.isFinite(value) ? value : undefined
}

/** The agent's own work: its messages, tool results and an error that ended
 *  the turn. A typed command or bookkeeping after the answer is not work. */
function agentRow(row: JsonlEntryData): boolean {
  if (row.type === 'assistant') return true
  if (row.type === 'user') return isToolResultEntry(row)
  return row.type === 'system' && (row as { subtype?: string }).subtype === 'api_error'
}

export function latestTime(rows: readonly JsonlEntryData[]): number | undefined {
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
 *  its MCP result's `_meta`, which the CLI keeps on the result row. */
const PERMISSION_WAIT = 'bridge/userWaitMs'

function permissionWait(row: JsonlEntryData): number | undefined {
  const meta = (row as { mcpMeta?: { _meta?: Record<string, unknown> } }).mcpMeta?._meta
  const ms = meta?.[PERMISSION_WAIT]
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined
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
export function userWait(rows: readonly JsonlEntryData[]): (from?: number, to?: number) => { waitMs?: number; waitingSince?: number } {
  const calls = new Map<string, { at?: number; waiting: boolean }>()
  const results = new Map<string, { at?: number; permission?: number }>()
  for (const row of rows) {
    for (const member of members(row)) {
      for (const block of blocks(member)) {
        if (block.type === 'tool_use' && block.id)
          calls.set(block.id, { at: timeOf(member), waiting: WAITING_TOOLS.has(prettyToolName(block.name ?? '')) })
        else if (block.type === 'tool_result' && block.tool_use_id)
          results.set(block.tool_use_id, { at: timeOf(member), permission: permissionWait(member) })
      }
    }
  }
  const spans: Array<[number, number]> = []
  let waitingSince: number | undefined
  for (const [id, call] of calls) {
    if (call.at === undefined) continue
    const result = results.get(id)
    if (!result) {
      if (call.waiting) waitingSince = Math.min(waitingSince ?? call.at, call.at)
      continue
    }
    if (result.at === undefined || result.at <= call.at) continue
    // The person is asked as the call starts; the tool runs after the answer.
    if (call.waiting) spans.push([call.at, result.at])
    else if (result.permission) spans.push([call.at, Math.min(result.at, call.at + result.permission)])
  }
  return (from = -Infinity, to = Infinity) => {
    const waitMs = covered(spans.map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a))
    const open = waitingSince !== undefined && waitingSince <= to ? Math.max(from, waitingSince) : undefined
    return { ...(waitMs ? { waitMs } : {}), ...(open !== undefined ? { waitingSince: open } : {}) }
  }
}

export function earliestTime(rows: readonly JsonlEntryData[]): number | undefined {
  let earliest: number | undefined
  for (const row of rows) {
    for (const member of timedMembers(row)) {
      if (!agentRow(member)) continue
      const at = timeOf(member)
      if (at !== undefined && (earliest === undefined || at < earliest)) earliest = at
    }
  }
  return earliest
}

function target(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const value = input as Record<string, unknown>
  for (const key of ['file_path', 'path', 'command', 'pattern', 'url', 'description', 'query', 'prompt']) {
    const text = value[key]
    if (typeof text === 'string' && text.trim()) return text.trim().split('\n')[0]!
  }
  return ''
}

/** "Read src/a.ts" for the latest tool call; "thinking" or "writing" otherwise. */
export function stepLabel(rows: readonly JsonlEntryData[]): string {
  for (let i = rows.length - 1; i >= 0; i--) {
    const uses = toolUses(rows[i]!)
    const last = uses[uses.length - 1]
    if (last) {
      const where = target(last.input)
      return where ? `${prettyToolName(last.name ?? 'tool')} ${where}` : prettyToolName(last.name ?? 'tool')
    }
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
