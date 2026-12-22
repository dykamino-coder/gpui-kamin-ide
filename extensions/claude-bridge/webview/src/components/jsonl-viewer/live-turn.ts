// The one place that says what the running turn does now.
//
// A turn at work used to be shown in up to three places at once: the running
// step fold, the streaming row (a thought, a call whose arguments arrive) and a
// strip above the input. This projection takes all of it out of the feed's rows
// and gives it to one line at the end of the feed (LiveTurnLine). Text for the
// reader stays in the feed. Runs per render on the last turn only.
import type { JsonlEntryData } from '../../types/jsonl'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { isTurnSteps, type TurnStepsEntry } from './turn-steps'
import { blocks, isPromptRow, stepLabel, toolUses, WAITING_TOOLS } from './turn-step-rows'
import { isNarrationThinkingEntry, prettyToolName } from './utils'

export interface LiveTurn {
  /** The feed's rows without what the line shows. */
  rows: JsonlEntryData[]
  /** Names the turn for the reader's open/closed choice. */
  key: string
  /** The running steps, while nothing for the reader follows them. */
  fold?: TurnStepsEntry
  /** Streaming thoughts and calls, not in the fold yet. */
  streaming: JsonlEntryData[]
  /** What happens now; undefined when the records do not say. */
  label?: string
  /** The end of the thought being streamed. */
  preview?: string
  /** The turn waits for the person. */
  waiting: boolean
}

const PREVIEW_CHARS = 120

const settled = new WeakMap<TurnStepsEntry, TurnStepsEntry>()
/** Running steps that prose already follows: their work is done. */
function settle(fold: TurnStepsEntry): TurnStepsEntry {
  let copy = settled.get(fold)
  if (!copy) settled.set(fold, (copy = { ...fold, _turnSteps: { ...fold._turnSteps, running: false } }))
  return copy
}

/** What the streaming row does now, from the block it is writing. */
function streamState(row: JsonlEntryData): Pick<LiveTurn, 'label' | 'preview'> {
  const all = blocks(row)
  const block = (row.__streaming ? all[row.__streamingActiveBlock ?? -1] : undefined) ?? all.at(-1)
  if (block?.type === 'tool_use')
    return { label: row.__streaming ? `Preparing ${prettyToolName(block.name ?? 'tool')}` : stepLabel([row]) }
  if (block?.type === 'text') return { label: 'Writing' }
  if (block?.type !== 'thinking') return {}
  const text = (block.thinking ?? '').slice(-PREVIEW_CHARS * 2).replace(/\s+/g, ' ').trim()
  return { label: 'Thinking', preview: text.length > PREVIEW_CHARS ? `…${text.slice(-PREVIEW_CHARS)}` : text }
}

const pendingQuestion = (row: JsonlEntryData | undefined, results?: ToolResultMap): boolean => !!row &&
  toolUses(row).some(call => WAITING_TOOLS.has(prettyToolName(call.name ?? '')) && !(call.id && results?.has(call.id)))

/** Thoughts the CLI prints as text for the reader, or shows unfolded, stay in the
 *  feed. `thoughtsOpen`: the chat's own setting for that, if it has one. */
export function liveTurn(rows: JsonlEntryData[], results?: ToolResultMap, thoughtsOpen?: boolean): LiveTurn {
  let start = rows.length - 1
  // A message still waiting in the queue does not start the running turn.
  while (start >= 0 && !(isPromptRow(rows[start]!) && !rows[start]!.submissionId)) start--
  const out = rows.slice(0, start + 1)
  const streaming: JsonlEntryData[] = []
  let state: Pick<LiveTurn, 'label' | 'preview'> = {}
  for (const row of rows.slice(start + 1)) {
    if (row.__streaming === undefined || row.type !== 'assistant' || row.isSidechain) {
      out.push(row)
      if (!row.submissionId) state = {}
      continue
    }
    state = streamState(row)
    const all = blocks(row)
    const keepThoughts = isNarrationThinkingEntry(row) || (thoughtsOpen ?? row.thinkingExpanded ?? false)
    const feed = all.filter(block => block.type === 'thinking' ? keepThoughts : block.type === 'text' ? !!block.text?.trim()
      : block.type !== 'tool_use')
    if (feed.length === all.length) { out.push(row); continue }
    const work = all.filter(block => !feed.includes(block))
    const active = all[row.__streamingActiveBlock ?? -1]
    const part = (content: typeof all): JsonlEntryData => ({ ...row, message: { ...row.message!, content },
      __streamingActiveBlock: active ? content.indexOf(active) : row.__streamingActiveBlock })
    if (feed.length) out.push(part(feed))
    if (work.some(block => block.type === 'tool_use' || block.thinking?.trim())) streaming.push(part(work))
  }
  let fold: TurnStepsEntry | undefined
  const last = out.at(-1)
  if (last && isTurnSteps(last) && last._turnSteps.running) {
    fold = last
    out.pop()
  } else {
    for (let i = out.length - 1; i > start; i--) {
      const row = out[i]!
      if (isTurnSteps(row) && row._turnSteps.running) out[i] = settle(row)
    }
  }
  const waiting = !streaming.length && (fold?._turnSteps.waitingSince !== undefined || pendingQuestion(out.at(-1), results))
  return {
    rows: out, key: `live-${String(rows[start]?.uuid ?? 'continued')}`, fold, streaming, waiting,
    ...(waiting ? { label: 'Waiting for your answer' } : state.label ? state : { label: fold?._turnSteps.current }),
  }
}
