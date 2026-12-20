import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { foldAssistantEntries, foldAssistantParts, mergeAssistantEntry } from './merge-assistant'

const row = (i: number): JsonlEntryData => ({
  type: 'assistant', uuid: 'u' + i, parentUuid: 'u' + (i - 1), _pos: i,
  message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: String(i) }] },
})

it('folds reverse pages once, keeping the first slot and all aliases in arrival order', () => {
  const parts = Array.from({ length: 1200 }, (_, i) => row(1200 - i))
  const other = { type: 'system', uuid: 'notice' }
  const [reply, notice] = foldAssistantEntries([parts[0]!, other, ...parts.slice(1)])
  expect(notice).toBe(other)
  expect(reply!.uuid).toBe('u1200')
  expect(reply!.parentUuid).toBe('u0')
  expect(reply!.__uuids).toEqual(parts.map(p => p.uuid))
  expect(reply!.__assistantParts).toEqual(parts.slice().reverse())
  expect(reply!.message!.content).toEqual(Array.from({ length: 1200 }, (_, i) => ({ type: 'text', text: String(i + 1) })))
})

it('preserves thinking durations, source rows, nested aliases and streamed placeholders', () => {
  const thinking: JsonlEntryData = { ...row(1), thinkingDurationMs: 850,
    message: { id: 'm', role: 'assistant', content: [{ type: 'thinking', thinking: 'plan' }] } }
  const stub = { ...row(0), __streaming: true }
  for (const parts of [
    [row(3), thinking, row(2)],
    [stub, thinking, row(2)],
    [mergeAssistantEntry(thinking, row(3)), row(2), row(4)],
    [{ ...thinking, __uuids: ['alias', 'u1'] }, row(2), row(3)],
  ]) {
    expect(foldAssistantParts(parts)).toEqual(parts.reduce(mergeAssistantEntry))
  }
  expect(foldAssistantParts([thinking])).toBe(thinking)
})
