import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { foldTurnSteps, isTurnSteps, workedMs } from './turn-steps'
import { getRenderModel } from './derived-cache'
import { displayRows } from './display-rows'
import { turnBoundaryContext } from './turn-boundary-context'

const at = (s: number) => new Date(s * 1000).toISOString()
const user = (id: string, s: number, text: string, isMeta = false): JsonlEntryData => ({
  type: 'user', uuid: id, timestamp: at(s), isMeta, message: { role: 'user', content: text },
})
const tool = (id: string, from: number, to: number, name = 'Read'): JsonlEntryData => ({
  type: 'tool_group', uuid: id, _groupEntries: [
    { type: 'assistant', uuid: `${id}-call`, timestamp: at(from), message: { role: 'assistant',
      content: [{ type: 'tool_use', id, name, input: {} }] } },
    { type: 'user', uuid: `${id}-result`, timestamp: at(to), message: { role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
  ],
})
const answer = (s: number): JsonlEntryData => ({
  type: 'assistant', uuid: 'answer', timestamp: at(s), message: { role: 'assistant', content: 'Done' },
})
const rows = (): JsonlEntryData[] => [
  user('prompt', 0, 'Do it'), tool('a', 1, 7),
  user('notice', 8, '<task-notification><task-id>background</task-id><status>completed</status></task-notification>'),
  { ...answer(8), uuid: 'progress', message: { role: 'assistant', content: 'First stage complete' } },
  tool('b', 9, 20), user('during', 21, 'Queued input while working', true),
  tool('question', 22, 32, 'AskUserQuestion'), tool('c', 33, 45), answer(50),
]

describe('worked time belongs to each block', () => {
  it('partitions blocks split by agent text and a message, subtracting waits once', () => {
    const folds = foldTurnSteps(rows(), { working: false }).rows.filter(isTurnSteps)
    const times = folds.map(f => workedMs(f._turnSteps, 100_000)!)
    expect(times).toEqual([6_000, 13_000, 20_000])
    expect(times.reduce((sum, time) => sum + time, 0)).toBe(50_000 - 1000 - 10_000)
  })

  it('advances only the last block while running', () => {
    const folds = foldTurnSteps(rows().slice(0, -1), { working: true }).rows.filter(isTurnSteps)
    expect(folds.map(f => f._turnSteps.running)).toEqual([false, false, true])
    expect(folds.map(f => workedMs(f._turnSteps, 60_000))).toEqual([6_000, 13_000, 30_000])
  })

  it.each(['claude', 'codex', 'antigravity'])('%s: excludes a day queued before the first engine record', (engine) => {
    const input = [user(`${engine}-prompt`, 0, 'Do it'), tool('a', 86400, 86407), answer(86410)]
    const closed = foldTurnSteps(input, { working: false }).rows.find(isTurnSteps)!
    expect(workedMs(closed._turnSteps, 90_000_000)).toBe(10_000)
    const running = foldTurnSteps(input.slice(0, -1), { working: true }).rows.find(isTurnSteps)!
    expect(workedMs(running._turnSteps, 86_412_000)).toBe(12_000)
  })

  it.each(['claude', 'codex', 'antigravity'])('%s: retains timestamps of assembled records and split text/tool parts', (engine) => {
    const input: JsonlEntryData[] = [user('prompt', 0, 'Do it'),
      { type: 'assistant', uuid: 'text', timestamp: at(86400), message: { id: 'reply', role: 'assistant', content: [{ type: 'text', text: 'Starting' }] } },
      { type: 'assistant', uuid: 'call', timestamp: at(86402), message: { id: 'reply', role: 'assistant', content: [{ type: 'tool_use', id: 'read', name: 'Read', input: {} }] } },
      { type: 'user', uuid: 'result', timestamp: at(86407), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read', content: 'ok' }] } }, answer(86410),
    ]
    const model = getRenderModel(`block-time-${engine}`, input, [], 0, 1)
    const shown = displayRows(model, input, undefined, true, false, turnBoundaryContext(null))
    const folded = shown.rows.find(isTurnSteps)!
    expect(folded._turnSteps.startMs).toBe(86_400_000)
    expect(workedMs(folded._turnSteps, 90_000_000)).toBe(10_000)
  })
})
