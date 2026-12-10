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
    for (const member of members(row)) {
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

/** The turn's waits on the person: closed ones summed, and the start of one
 *  still open. */
export function userWait(rows: readonly JsonlEntryData[]): { waitMs?: number; waitingSince?: number } {
  const calls = new Map<string, number | undefined>()
  const results = new Map<string, number | undefined>()
  for (const row of rows) {
    for (const member of members(row)) {
      for (const block of blocks(member)) {
        if (block.type === 'tool_use' && block.id && WAITING_TOOLS.has(prettyToolName(block.name ?? '')))
          calls.set(block.id, timeOf(member))
        else if (block.type === 'tool_result' && block.tool_use_id) results.set(block.tool_use_id, timeOf(member))
      }
    }
  }
  let waitMs = 0
  let waitingSince: number | undefined
  for (const [id, called] of calls) {
    if (called === undefined) continue
    if (!results.has(id)) {
      waitingSince = Math.min(waitingSince ?? called, called)
      continue
    }
    const answered = results.get(id)
    if (answered !== undefined && answered > called) waitMs += answered - called
  }
  return { ...(waitMs ? { waitMs } : {}), ...(waitingSince !== undefined ? { waitingSince } : {}) }
}

export function earliestTime(rows: readonly JsonlEntryData[]): number | undefined {
  let earliest: number | undefined
  for (const row of rows) {
    for (const member of members(row)) {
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
