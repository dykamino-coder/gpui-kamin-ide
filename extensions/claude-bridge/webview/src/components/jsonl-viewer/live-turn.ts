// Единственная проекция активности: ни поток, ни отправленный инструмент
// не монтируют собственный индикатор вне устойчивой области текущего хода.
import type { JsonlEntryData } from '../../types/jsonl'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { blocks, isPromptRow, isStep, isThinkingOnly, stepLabel, toolUses } from './turn-step-rows'

export type LiveTurn = JsonlEntryData & {
  type: 'live_turn'
  live: { entries: JsonlEntryData[]; completed: JsonlEntryData[]; count: number; label: string }
}

export function isLiveTurn(row: JsonlEntryData): row is LiveTurn { return row.type === 'live_turn' }

const prose = new WeakMap<JsonlEntryData, JsonlEntryData>()
/** Текст остаётся в ленте; индикаторы thinking/tool принадлежат только статусу. */
export function liveProse(row: JsonlEntryData): JsonlEntryData | undefined {
  if (row.type !== 'assistant') return undefined
  const content = row.message?.content
  const text = typeof content === 'string' ? content : blocks(row).filter(b => b.type === 'text')
  if (typeof text === 'string' ? !text.trim() : !text.some(b => b.text?.trim())) return undefined
  let projected = prose.get(row)
  if (!projected) {
    projected = { ...row, __streaming: false, message: { ...row.message!, content: text } }
    prose.set(row, projected)
  }
  return projected
}

function step(row: JsonlEntryData): boolean {
  // History keeps every prose row outside its folds. During a live turn the
  // same row also owns activity, so classify its non-prose blocks and emit its
  // text separately. Reader tools and media retain their standalone UI.
  const activity = row.type === 'assistant' && liveProse(row)
    ? { ...row, __streaming: undefined, message: { ...row.message!, content: blocks(row).filter(b => b.type !== 'text') } }
    : row.__streaming === undefined ? row : { ...row, __streaming: undefined }
  return !row.isApiErrorMessage && isStep(activity)
}

export function liveTurn(entries: JsonlEntryData[], key: string, results?: ToolResultMap): LiveTurn {
  const completed = entries.filter(row => row.__streaming === undefined &&
    toolUses(row).every(call => call.id && results?.has(call.id)))
  let label = 'Thinking'
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i]!
    const calls = toolUses(row)
    const pending = calls.filter(call => !call.id || !results?.has(call.id))
    if (pending.length) {
      label = row.__streaming === true ? `Preparing args · ${pending.at(-1)!.name ?? 'tool'}` : `Calling ${stepLabel([row])}`
      break
    }
    if (row.type === 'assistant') {
      const text = blocks(row).filter(b => b.type === 'text').map(b => b.text ?? '').join(' ').trim()
      label = text ? `Writing · ${text.slice(0, 160).replace(/\s+/g, ' ')}` : 'Thinking'
      break
    }
    if (row.type === 'user') break
  }
  return { type: 'live_turn', uuid: key, live: {
    entries, completed, count: completed.reduce((n, row) => n + (toolUses(row).length || (isThinkingOnly(row) ? 1 : 0)), 0), label,
  } }
}

/** Отделяем только последний ход. История проходит прежнюю свёртку без изменений. */
export function projectLiveTurn(rows: JsonlEntryData[], working: boolean, results?: ToolResultMap): JsonlEntryData[] {
  if (!working) return rows
  let start = rows.length - 1
  while (start >= 0 && !isPromptRow(rows[start]!)) start--
  // Локальная очередь ещё не стала выполняющимся ходом.
  while (start >= 0 && rows[start]!.submissionId) {
    start--
    while (start >= 0 && !isPromptRow(rows[start]!)) start--
  }
  const tail = rows.slice(start + 1)
  const entries = tail.filter(step)
  const key = `live-turn:${rows[start]?.uuid ?? 'continued'}`
  const queue = tail.flatMap(row => !step(row) ? [row] : liveProse(row) ? [liveProse(row)!] : [])
  return [...rows.slice(0, start + 1), ...queue, liveTurn(entries, key, results)]
}
