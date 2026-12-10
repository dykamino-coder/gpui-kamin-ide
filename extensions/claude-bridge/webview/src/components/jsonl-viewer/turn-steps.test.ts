import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { foldHolding, foldTurnSteps, isTurnSteps, workedText, type TurnStepsEntry } from './turn-steps'

const at = (s: number): string => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString()

const prompt = (id: string, s: number, text = 'do it'): JsonlEntryData => ({
  type: 'user', uuid: id, timestamp: at(s), message: { role: 'user', content: text },
})
const tools = (id: string, s: number, name = 'Read', input: unknown = { file_path: `src/${id}.ts` }): JsonlEntryData => {
  const call: JsonlEntryData = {
    type: 'assistant', uuid: `${id}-call`, timestamp: at(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name, input }] },
  }
  const result: JsonlEntryData = {
    type: 'user', uuid: `${id}-result`, timestamp: at(s + 1),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] },
  }
  return { type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s), _groupEntries: [call, result] }
}
const say = (id: string, s: number, text: string): JsonlEntryData => ({
  type: 'assistant', uuid: id, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text }] },
})
const keys = (rows: JsonlEntryData[]): string[] => rows.map((r) => (isTurnSteps(r) ? `[${r._stepEntries.map((s) => s.uuid).join(',')}]` : String(r.uuid)))

describe('turn steps fold', () => {
  it('folds everything between the prompt and the answer into one row with its worked time', () => {
    const rows = [prompt('p', 0), say('n1', 2, 'Looking.'), tools('a', 3), tools('b', 10), say('ans', 192, 'Done.')]
    const { rows: out } = foldTurnSteps(rows, { working: false })
    expect(keys(out)).toEqual(['p', '[n1,tool-group-a,tool-group-b]', 'ans'])
    const fold = out[1] as TurnStepsEntry
    expect(fold._turnSteps).toMatchObject({ steps: 2, failed: 0, running: false, startMs: Date.parse(at(0)), endMs: Date.parse(at(192)) })
    expect(workedText(fold._turnSteps.endMs! - fold._turnSteps.startMs!)).toBe('3 min 12 s')
  })

  it('keeps a question, an error that ended the turn and a compaction in view', () => {
    const ask = tools('q', 5, 'AskUserQuestion', { questions: [] })
    const error: JsonlEntryData = { type: 'system', subtype: 'api_error', uuid: 'err', timestamp: at(20) } as JsonlEntryData
    const compact: JsonlEntryData = { type: 'system', subtype: 'compact_boundary', uuid: 'cb', timestamp: at(30) } as JsonlEntryData
    const rows = [prompt('p', 0), tools('a', 1), ask, tools('b', 6), error, compact, tools('c', 31), say('ans', 40, 'ok')]
    expect(keys(foldTurnSteps(rows, { working: false }).rows)).toEqual(
      ['p', '[tool-group-a]', 'tool-group-q', '[tool-group-b]', 'err', 'cb', '[tool-group-c]', 'ans'],
    )
  })

  it('counts failed calls and names the current step of a running turn', () => {
    const rows = [prompt('old', 0), tools('x', 1), say('a0', 2, 'first'), prompt('p', 10), tools('a', 11), tools('b', 12, 'Bash', { command: 'npm test\nmore' })]
    const results = new Map([['t-a', { isError: true }]])
    const { rows: out } = foldTurnSteps(rows, { working: true, toolResults: results })
    const [first, live] = out.filter(isTurnSteps)
    expect(first!._turnSteps.running).toBe(false)
    expect(live!._turnSteps).toMatchObject({ running: true, failed: 1, current: 'Bash npm test' })
  })

  it('leaves rows without a prompt and the streaming row alone, and returns the same array when nothing folds', () => {
    const rows = [tools('a', 1), say('x', 2, 'hi')]
    expect(foldTurnSteps(rows, { working: false }).rows).toBe(rows)
    const stub: JsonlEntryData = { ...say('s', 5, 'partial'), __streaming: true }
    const out = foldTurnSteps([prompt('p', 0), tools('a', 1), stub, tools('b', 6)], { working: true }).rows
    expect(keys(out)).toEqual(['p', '[tool-group-a]', 's', '[tool-group-b]'])
  })

  it('reuses the previous row object while its steps are unchanged and finds the fold of a member row', () => {
    const rows = [prompt('p', 0), tools('a', 1), say('ans', 2, 'ok')]
    const first = foldTurnSteps(rows, { working: false })
    const again = foldTurnSteps(rows, { working: false, previous: first.folds })
    expect(again.rows[1]).toBe(first.rows[1])
    expect(foldHolding(again.folds, 'a-result')).toBe(String(first.rows[1]!.uuid))
    expect(foldHolding(again.folds, 'ans')).toBeUndefined()
  })

  it('gives no time when the prompt has no timestamp', () => {
    const p = prompt('p', 0)
    delete p.timestamp
    const fold = foldTurnSteps([p, tools('a', 1), say('ans', 2, 'ok')], { working: false }).rows[1] as TurnStepsEntry
    expect(fold._turnSteps.startMs).toBeUndefined()
  })
})
