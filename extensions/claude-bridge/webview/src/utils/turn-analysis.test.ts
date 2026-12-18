import { expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { analyzeTurns, TurnAnalyzer } from './turn-analysis'

const timestamp = (ms = 0) => new Date(1_700_000_000_000 + ms).toISOString()
const prompt = (id = 'u'): JsonlEntryData => ({
  type: 'user',
  uuid: id,
  timestamp: timestamp(),
  message: { role: 'user', content: 'Work' },
})
const call = (id: string, input: unknown = { path: 'a' }): JsonlEntryData => ({
  type: 'assistant',
  uuid: id,
  timestamp: timestamp(1000),
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Read', input }] },
})
const result = (id: string): JsonlEntryData => ({
  type: 'user',
  uuid: `r-${id}`,
  timestamp: timestamp(2000),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'Missing' }] },
})

it('matches a full scan at each appended record, including duplicates and completion', () => {
  const analyzer = new TurnAnalyzer()
  const entries: JsonlEntryData[] = [
    prompt(), call('one'), result('one'), call('two'), call('two'), result('two'), call('three'), result('three'),
    { type: 'system', subtype: 'turn_duration', timestamp: timestamp(9000), durationMs: 9000 },
    prompt('next'), call('four'),
  ]
  const prior = []
  for (let length = 1; length <= entries.length; length++) {
    const window = entries.slice(0, length)
    const actual = analyzer.update(window, Infinity)
    expect(actual).toEqual(analyzeTurns(window))
    prior.push({ actual, expected: JSON.stringify(actual) })
  }
  for (const { actual, expected } of prior) expect(JSON.stringify(actual)).toBe(expected)
})

it('rolls back a rewritten streaming tail without reading the stable prefix', () => {
  const read = vi.fn(() => 'a')
  const input = Object.defineProperty({}, 'path', { enumerable: true, get: read })
  const entries = [prompt(), call('one', input), { ...call('two'), __streaming: true }]
  const analyzer = new TurnAnalyzer()
  analyzer.update(entries)
  read.mockClear()
  entries[2] = call('two')
  const actual = analyzer.update(entries, 2)
  expect(read).not.toHaveBeenCalled()
  expect(actual.current).toMatchObject({ toolCalls: 2, repeatedCalls: 2 })
  expect(actual).toEqual(analyzeTurns(entries))
  entries[2] = { ...call('two'), interruptedByUser: true }
  expect(analyzer.update(entries, 2)).toEqual(analyzeTurns(entries))
})

it('rebuilds on edits before the checkpoint, prepends, trimming, and uncertain writes', () => {
  const analyzer = new TurnAnalyzer()
  let entries = [prompt(), call('one'), result('one'), call('two')]
  analyzer.update(entries)
  // The store may mutate an old record in place. Identity alone is insufficient.
  entries[1].message!.content = [{ type: 'tool_use', id: 'changed', name: 'Write', input: {} }]
  expect(analyzer.update(entries, 1)).toEqual(analyzeTurns(entries))
  entries = [prompt('earlier'), ...entries]
  expect(analyzer.update(entries, 0)).toEqual(analyzeTurns(entries))
  entries = entries.slice(2)
  expect(analyzer.update(entries, 0)).toEqual(analyzeTurns(entries))
  expect(analyzer.update([], 0)).toEqual({ completed: [], current: null })
  const next = [prompt('new'), call('fresh')]
  expect(analyzer.update(next, Infinity)).toEqual(analyzeTurns(next))
})

it('keeps the forty-turn bound when batches advance the checkpoint', () => {
  const analyzer = new TurnAnalyzer()
  const entries: JsonlEntryData[] = []
  for (let i = 0; i < 50; i++) {
    entries.push(prompt(`u-${i}`), call(`c-${i}`), {
      type: 'system',
      subtype: 'turn_duration',
      timestamp: timestamp(i * 10000 + 1000),
      durationMs: 1000,
    })
    expect(analyzer.update(entries, Infinity)).toEqual(analyzeTurns(entries))
  }
  expect(analyzer.update(entries, Infinity).completed).toHaveLength(40)
})
