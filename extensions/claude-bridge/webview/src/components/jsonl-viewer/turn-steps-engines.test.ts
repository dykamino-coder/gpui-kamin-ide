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

const engines = Object.entries(shapes as unknown as Record<string, JsonlEntryData[]>)
// Tool calls and thoughts each count: the Claude fixture has one call, the Codex
// and Antigravity turns a call and a thought each.
const STEPS: Record<string, number> = { claude: 1, codex: 2, antigravity: 2 }

const view = (engine: string, rows: JsonlEntryData[], working: boolean) => {
  const uuids = new Set(rows.map((row) => String(row.uuid)))
  const model = getRenderModel(`engine-turn-${engine}-${working}`, rows, [], 0, 1)
  return displayRows(model, rows, undefined, true, working, { known: (id: string) => uuids.has(id), turnStartAt: () => undefined } as never)
}
const text = (row: JsonlEntryData) =>
  (Array.isArray(row.message?.content) ? row.message.content : []).some((b) => b.type === 'text')

describe('a turn of every engine folds the same way', () => {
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
    expect(workedMs(info, Number.MAX_SAFE_INTEGER)).toBe(answerAt - Date.parse(String(prompt!.timestamp)))
  })

  it.each(engines)('%s: a running turn keeps its latest step inside the live row', (engine, rows) => {
    const { rows: out } = view(engine, rows.slice(0, -1), true)
    expect(out).toHaveLength(2)
    expect((out[1] as TurnStepsEntry)._turnSteps).toMatchObject({ running: true, steps: STEPS[engine] })
  })
})
