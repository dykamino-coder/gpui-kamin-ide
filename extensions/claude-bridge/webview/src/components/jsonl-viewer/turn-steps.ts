// A turn's intermediate steps as ONE foldable row (owner task 10.12, for our
// hosts and for embedders of this library).
//
// A turn runs from a real user prompt to the next one. Its steps — tool calls
// and their results, thinking-only and intermediate notes between them — sit
// between the prompt and the answer; a long turn of 40 tool calls was 40+ rows
// of tape before the answer. The fold pass replaces each run of steps with one
// synthetic `turn_steps` row holding the steps it stands for (the same pattern
// as `tool_group`'s `_groupEntries`), so a folded turn takes one slot of the
// render window and its steps are neither rendered nor measured.
//
// What needs the reader is never folded: the prompt, the answer, a question or
// plan approval, a widget, an error that ended the turn, a compaction, a visible
// attachment, a task notification, and the live streaming row. Such a row splits
// the run where it stands. Rows arrive from every engine in the same projected
// shape, so nothing here knows an engine.
//
// Time comes from record timestamps only (never a page timer), so a reload,
// replay or restart shows the same "worked" time: start = the prompt's
// timestamp, end = the latest stamped row of the turn. A running turn shows
// now - start.

import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { isCaveatOnlyEntry, isToolResultEntry, isVisibleAttachment, prettyToolName } from './utils'
import { taskNotificationText } from './task-notification'

export const TURN_STEPS = 'turn_steps'

/** Tools whose rows hold something the reader answers or must see. */
const READER_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'ShowWidget'])

export interface TurnSteps {
  /** The turn's prompt row uuid (its key for the per-turn toggle). */
  turn: string
  /** Steps in this run: tool calls, or rows when there were none. */
  steps: number
  /** Tool calls whose result is an error. */
  failed: number
  /** Prompt timestamp (ms) and the latest stamped row of the turn (ms). */
  startMs?: number
  endMs?: number
  /** The turn is the last one and the chat is working on it. */
  running: boolean
  /** One-line label of the latest step ("Read src/a.ts", "thinking"). */
  current: string
}

export type TurnStepsEntry = JsonlEntryData & { _stepEntries: JsonlEntryData[]; _turnSteps: TurnSteps }

export function isTurnSteps(entry: JsonlEntryData): entry is TurnStepsEntry {
  return entry.type === TURN_STEPS && Array.isArray((entry as { _stepEntries?: unknown })._stepEntries)
}

function blocks(entry: JsonlEntryData): ContentBlock[] {
  const content = entry.message?.content
  return Array.isArray(content) ? (content as ContentBlock[]) : []
}

/** Every row the entry stands for (a tool burst holds its members). */
function members(entry: JsonlEntryData): JsonlEntryData[] {
  return entry.type === 'tool_group' && Array.isArray(entry._groupEntries) ? entry._groupEntries : [entry]
}

function toolUses(entry: JsonlEntryData): ContentBlock[] {
  return members(entry).flatMap((row) => (row.type === 'assistant' ? blocks(row).filter((b) => b.type === 'tool_use') : []))
}

/** A message the person typed, which starts a turn. */
export function isPromptRow(entry: JsonlEntryData): boolean {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false
  if (isToolResultEntry(entry) || isCaveatOnlyEntry(entry)) return false
  return taskNotificationText(entry) === null
}

/** A row that stays in view: it is not a step even inside a turn. */
function staysOut(entry: JsonlEntryData): boolean {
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
function isStep(entry: JsonlEntryData): boolean {
  if (staysOut(entry)) return false
  if (entry.type === 'tool_group') return true
  if (entry.type === 'user') return isToolResultEntry(entry)
  if (entry.type === 'assistant') return true
  return entry.type === 'system'
}

function timeOf(entry: JsonlEntryData): number | undefined {
  const value = Date.parse(String(entry.timestamp ?? ''))
  return Number.isFinite(value) ? value : undefined
}

function latestTime(rows: readonly JsonlEntryData[]): number | undefined {
  let latest: number | undefined
  for (const row of rows) {
    for (const member of members(row)) {
      const at = timeOf(member)
      if (at !== undefined && (latest === undefined || at > latest)) latest = at
    }
  }
  return latest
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

export interface FoldOptions {
  /** The chat is working on its last turn. */
  working: boolean
  /** tool_use_id → result, to count failed calls. */
  toolResults?: Map<string, { isError: boolean }>
  /** Rows the fold pass made last time, reused while their steps are the same
   *  objects so the viewer's row cache keeps hitting. */
  previous?: Map<string, TurnStepsEntry>
}

function sameRows(a: readonly JsonlEntryData[], b: readonly JsonlEntryData[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** The displayed rows with each run of a turn's steps folded into one row.
 *  Returns the input array itself when nothing folds. */
export function foldTurnSteps(rows: readonly JsonlEntryData[], options: FoldOptions): {
  rows: JsonlEntryData[]
  folds: Map<string, TurnStepsEntry>
} {
  const folds = new Map<string, TurnStepsEntry>()
  const out: JsonlEntryData[] = []
  let lastPrompt = -1
  for (let i = rows.length - 1; i >= 0; i--) if (isPromptRow(rows[i]!)) { lastPrompt = i; break }
  let i = 0
  let prompt: JsonlEntryData | undefined
  let promptIndex = -1
  let turnEnd = rows.length
  while (i < rows.length) {
    const row = rows[i]!
    if (isPromptRow(row)) {
      prompt = row
      promptIndex = i
      turnEnd = i + 1
      while (turnEnd < rows.length && !isPromptRow(rows[turnEnd]!)) turnEnd++
      out.push(row)
      i++
      continue
    }
    if (!prompt || !isStep(row)) {
      out.push(row)
      i++
      continue
    }
    // The answer is the turn's last assistant row with text after its last
    // tool call: it stays in view, as does anything after it.
    let lastTool = -1
    for (let k = turnEnd - 1; k > promptIndex; k--) {
      const candidate = rows[k]!
      if (candidate.type === 'tool_group' || (candidate.type === 'user' && isToolResultEntry(candidate))) { lastTool = k; break }
    }
    if (i > lastTool) {
      out.push(row)
      i++
      continue
    }
    let j = i
    while (j <= lastTool && isStep(rows[j]!)) j++
    const steps = rows.slice(i, j)
    const calls = steps.flatMap(toolUses)
    const running = options.working && promptIndex === lastPrompt
    const turn = String(prompt.uuid ?? promptIndex)
    const key = `steps-${String(steps[0]!.uuid ?? `${turn}-${i}`)}`
    const info: TurnSteps = {
      turn,
      steps: calls.length || steps.length,
      failed: calls.filter((b) => b.id && options.toolResults?.get(b.id)?.isError).length,
      startMs: timeOf(prompt),
      endMs: latestTime(rows.slice(promptIndex, turnEnd)),
      running,
      current: stepLabel(steps),
    }
    const old = options.previous?.get(key)
    const reuse =
      old && sameRows(old._stepEntries, steps) && JSON.stringify(old._turnSteps) === JSON.stringify(info)
    const fold: TurnStepsEntry = reuse
      ? old
      : { type: TURN_STEPS, uuid: key, timestamp: steps[0]!.timestamp, _stepEntries: steps, _turnSteps: info }
    folds.set(key, fold)
    out.push(fold)
    i = j
  }
  return { rows: folds.size === 0 ? (rows as JsonlEntryData[]) : out, folds }
}

/** The fold that holds a row (by uuid), if any. */
export function foldHolding(folds: ReadonlyMap<string, TurnStepsEntry>, uuid: string): string | undefined {
  for (const [key, fold] of folds) {
    for (const step of fold._stepEntries) if (members(step).some((row) => row.uuid === uuid)) return key
  }
  return undefined
}
