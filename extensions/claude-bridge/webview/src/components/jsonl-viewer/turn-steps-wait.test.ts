import { describe, expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { foldTurnSteps, isTurnSteps, workedMs, type TurnStepsEntry } from './turn-steps'

// "Worked" is the agent's work. Time the turn waited on the person — a question
// or a plan approval open until they answered, or until an Escape or the next
// message cancelled it and stamped its result — is not work (stand 10.12: a
// question cancelled 13 min later read "worked 13 min 24 s").

const at = (s: number): string => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString()
const prompt = (id: string, s: number): JsonlEntryData => ({
  type: 'user', uuid: id, timestamp: at(s), message: { role: 'user', content: 'do it' },
})
const call = (id: string, s: number, name: string, resultAt?: number): JsonlEntryData => {
  const use: JsonlEntryData = {
    type: 'assistant', uuid: `${id}-call`, timestamp: at(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name, input: {} }] },
  }
  if (resultAt === undefined) return { type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s), _groupEntries: [use] }
  const result: JsonlEntryData = {
    type: 'user', uuid: `${id}-result`, timestamp: at(resultAt),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'cancelled', is_error: true }] },
  }
  return { type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s), _groupEntries: [use, result] }
}
const say = (id: string, s: number): JsonlEntryData => ({
  type: 'assistant', uuid: id, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
})
const fold = (rows: JsonlEntryData[], working = false): TurnStepsEntry => foldTurnSteps(rows, { working }).rows.find(isTurnSteps)!

describe('worked time leaves out the wait for the person', () => {
  it('parses each immutable timestamp only once across waits and repeated folds', () => {
    const group = call('q', 3, 'AskUserQuestion', 9)
    const rows = [prompt('p', 0), call('a', 1, 'Read', 2), group, say('end', 10)]
    const parse = vi.spyOn(Date, 'parse')
    try {
      const first = fold(rows)._turnSteps
      expect(first.waitMs).toBe(6000)
      expect(fold(rows)._turnSteps).toEqual(first)
      expect(parse.mock.calls.filter(([stamp]) => stamp === at(1))).toHaveLength(1)
    } finally { parse.mockRestore() }
  })

  it('a question cancelled 13 min later', () => {
    const info = fold([prompt('p', 0), call('a', 1, 'Read', 3), call('q', 7, 'AskUserQuestion', 7 + 804)])._turnSteps
    expect(workedMs(info, Date.parse(at(2000)))).toBe(6000)
  })

  it('a question answered after 5 min, then more work', () => {
    const rows = [prompt('p', 0), call('a', 1, 'Read', 3), call('q', 4, 'AskUserQuestion', 304), call('b', 305, 'Read', 306), say('ans', 310)]
    const blocks = foldTurnSteps(rows, { working: false }).rows.filter(isTurnSteps)
    const times = blocks.map(block => workedMs(block._turnSteps, Date.parse(at(2000))))
    expect(times).toEqual([2000, 7000])
    expect(times.reduce<number>((sum, time) => sum + (time ?? 0), 0)).toBe(9000)
  })

  it('a running turn stops counting while its question is open', () => {
    const rows = [prompt('p', 0), call('a', 1, 'Read', 3), call('q', 6, 'AskUserQuestion')]
    expect(workedMs(fold(rows, true)._turnSteps, Date.parse(at(600)))).toBe(5000)
  })

  it('a tool the agent runs counts in full', () => {
    const rows = [prompt('p', 0), call('a', 1, 'Bash', 400), say('ans', 401)]
    expect(workedMs(fold(rows)._turnSteps, Date.parse(at(2000)))).toBe(400_000)
  })
})
