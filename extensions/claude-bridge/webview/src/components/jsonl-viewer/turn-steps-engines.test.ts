// One turn of each engine, as its projector writes it (the server test
// engine-turn-shapes.test.ts keeps the fixture equal to the projectors), through
// the viewer's own pipeline: the prompt and the answer stay in view, every row
// between them is in ONE folded row, timed from the records, the same for all.
import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { getRenderModel } from './derived-cache'
import { displayRows } from './display-rows'
import { isPromptRow, isTurnSteps, workedMs, type TurnStepsEntry } from './turn-steps'
import shapes from './__fixtures__/engine-turns.json'
import questions from './__fixtures__/engine-questions.json'

const engines = Object.entries(shapes as unknown as Record<string, JsonlEntryData[]>)
// Tool calls and thoughts each count: the Claude fixture has one call, the Codex
// and Antigravity turns a call and a thought each.
const STEPS: Record<string, number> = { claude: 1, codex: 2, antigravity: 2 }
const WORKED: Record<string, number> = { claude: 2000, codex: 27, antigravity: 7000 }

const view = (engine: string, rows: JsonlEntryData[], working: boolean) => {
  const uuids = new Set(rows.map((row) => String(row.uuid)))
  const model = getRenderModel(`engine-turn-${engine}-${working}`, rows, [], 0, 1)
  return displayRows(model, rows, undefined, working, { known: (id: string) => uuids.has(id)})
}
const text = (row: JsonlEntryData) =>
  (Array.isArray(row.message?.content) ? row.message.content : []).some((b) => b.type === 'text')

describe('a turn of every engine folds the same way', () => {
  it.each(['claude', 'codex', 'antigravity'])('%s: thinking and answer in one message still count as work', (engine) => {
    const rows = [
      { type: 'user', uuid: 'prompt', timestamp: '2026-12-16T00:00:00Z', message: { role: 'user', content: 'Hi' } },
      { type: 'assistant', uuid: 'thought', parentUuid: 'prompt', timestamp: '2026-12-16T00:00:01Z', message: { id: 'reply', role: 'assistant', content: [{ type: 'thinking', thinking: 'Consider it' }] } },
      { type: 'assistant', uuid: 'answer', parentUuid: 'thought', timestamp: '2026-12-16T00:00:02Z', message: { id: 'reply', role: 'assistant', content: [{ type: 'text', text: 'Hello' }] } },
    ] as JsonlEntryData[]
    const { rows: out } = view(`${engine}-thinking-only`, rows, false)
    expect(out).toHaveLength(3)
    expect(isTurnSteps(out[1]!)).toBe(true)
    expect((out[1] as TurnStepsEntry)._turnSteps).toMatchObject({ steps: 1, startMs: Date.parse(String(rows[1]!.timestamp)), endMs: Date.parse(String(rows[2]!.timestamp)) })
    expect(text(out[2]!)).toBe(true)
  })
  it.each(engines)('%s: prompt, one steps row with the worked time, answer', (engine, rows) => {
    expect(rows.length).toBeGreaterThan(3)
    const { rows: out } = view(engine, rows, false)
    expect(out).toHaveLength(3)
    const [prompt, fold, answer] = out
    expect(isPromptRow(prompt!)).toBe(true)
    expect(isTurnSteps(fold!)).toBe(true)
    expect(answer!.type).toBe('assistant')
    expect(text(answer!)).toBe(true)
    const info = (fold as TurnStepsEntry)._turnSteps
    expect(info).toMatchObject({ steps: STEPS[engine], failed: 0, running: false })
    const answerAt = Date.parse(String(answer!.timestamp))
    expect(info.endMs).toBe(answerAt)
    expect(workedMs(info, Number.MAX_SAFE_INTEGER)).toBe(WORKED[engine])
  })

  it.each(Object.entries(questions as unknown as Record<string, JsonlEntryData[]>))('%s: ten minutes the person took to answer are not work', (engine, rows) => {
    const { rows: out } = view(`${engine}-question`, rows, false)
    const info = (out.find(isTurnSteps) as TurnStepsEntry)._turnSteps
    expect(info.waitMs).toBe(600_000)
    expect(workedMs(info, Number.MAX_SAFE_INTEGER)).toBe(3000)
  })

  it.each(engines)('%s: a running turn keeps its latest step inside the live row', (engine, rows) => {
    const { rows: out } = view(engine, rows.slice(0, -1), true)
    expect(out).toHaveLength(2)
    expect((out[1] as TurnStepsEntry)._turnSteps).toMatchObject({ running: true, steps: STEPS[engine] })
  })
})
