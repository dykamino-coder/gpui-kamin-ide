// W30: an answer whose final row never came stops costing work once it has
// outlived its stream: no timer keeps walking every tab, and the next turn
// settles it at once.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, applyStreamingEntry, forgetJsonlTab, jsonlEntriesByTab } from './jsonl'
import type { JsonlEntryData } from '../types/jsonl'

const TAB = 'stalled-answer'
const stub = (text: string) =>
  ({ type: 'assistant', __streaming: true, message: { id: 'm-stalled', role: 'assistant', content: [{ type: 'text', text }] } }) as unknown as JsonlEntryData
const user = (text: string, uuid: string) =>
  ({ type: 'user', uuid, timestamp: new Date(Date.now() + 60_000).toISOString(), message: { role: 'user', content: [{ type: 'text', text }] } }) as unknown as JsonlEntryData
const streaming = () => (jsonlEntriesByTab.value.get(TAB) ?? []).filter((e) => e.__streaming !== undefined)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  forgetJsonlTab(TAB)
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('keeps a stalled answer on screen without a timer once its stream is over', () => {
  appendJsonlEntries(TAB, [user('question', 'u1')])
  applyStreamingEntry(TAB, stub('a partial answer'))
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  vi.advanceTimersByTime(60_000)
  expect(streaming()).toHaveLength(1)
  expect(vi.getTimerCount(), 'no periodic walk while nothing streams').toBe(0)
})

it('settles the stalled answer when the next turn arrives, without waiting for a timer', () => {
  appendJsonlEntries(TAB, [user('question', 'u1')])
  applyStreamingEntry(TAB, stub('a partial answer'))
  vi.advanceTimersByTime(60_000)
  appendJsonlEntries(TAB, [user('next question', 'u2')])
  expect(streaming()).toHaveLength(0)
})
