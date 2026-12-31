// W30: an answer whose final row never came stops costing work once it has
// outlived its stream: no timer keeps walking every tab, and the next turn
// settles it at once.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, applyStreamingDelta, applyStreamingEntry, forgetJsonlTab, jsonlEntriesByTab } from './jsonl'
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
  expect(streaming()[0]?.__streaming).toBe(false)
  expect(vi.getTimerCount(), 'no periodic walk while nothing streams').toBe(0)
  applyStreamingDelta(TAB, { kind: 'text', msgId: 'm-stalled', blockIdx: 0, appendText: ' continued' })
  expect(streaming()[0]).toMatchObject({ __streaming: true, message: { content: [{ text: 'a partial answer continued' }] } })
  vi.advanceTimersByTime(60_000)
})

it('settles the stalled answer when the next turn arrives, without waiting for a timer', () => {
  appendJsonlEntries(TAB, [user('question', 'u1')])
  applyStreamingEntry(TAB, stub('a partial answer'))
  vi.advanceTimersByTime(60_000)
  appendJsonlEntries(TAB, [user('next question', 'u2')])
  expect(streaming()).toHaveLength(0)
})

const apiError = () => ({
  type: 'assistant', uuid: 'error', timestamp: new Date().toISOString(), isApiErrorMessage: true,
  message: { id: 'error', role: 'assistant', content: 'Connection lost mid-response' },
} as JsonlEntryData)

it('retires a thinking-only placeholder after an API error without a replacement reply', () => {
  const pending = stub('')
  pending.message!.content = [{ type: 'thinking', thinking: 'hm' }]
  applyStreamingEntry(TAB, pending)
  appendJsonlEntries(TAB, [apiError()])
  vi.advanceTimersByTime(60_000)
  expect(jsonlEntriesByTab.value.get(TAB)?.map(e => e.uuid)).toEqual(['error'])
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['string', 'blocks'])('preserves the partial %s answer after an API interruption until a real reply replaces it', format => {
  const pending = stub('Partial reply')
  if (format === 'string') pending.message!.content = 'Partial reply'
  applyStreamingEntry(TAB, pending)
  const interruption = apiError()
  appendJsonlEntries(TAB, [interruption])
  vi.advanceTimersByTime(60_000)
  expect(streaming()).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
  appendJsonlEntries(TAB, [{ ...interruption, isApiErrorMessage: false, uuid: 'retry',
    message: { id: 'retry', role: 'assistant', content: 'Complete reply' } }])
  expect(streaming()).toHaveLength(0)
  expect(jsonlEntriesByTab.value.get(TAB)?.map(e => e.uuid)).toEqual(['error', 'retry'])
})

it('retains string prose when a thinking part arrives first and resolves it once on text commit', () => {
  const pending = stub('')
  pending.message!.content = 'Partial'
  applyStreamingEntry(TAB, pending)
  const part = { type: 'assistant', uuid: 'thought',
    message: { id: 'm-stalled', role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }] } } as JsonlEntryData
  appendJsonlEntries(TAB, [part])
  expect(streaming()[0]?.message?.content).toBe('Partial')
  const final = { ...part, uuid: 'complete', message: { ...part.message!, content: 'Complete' } }
  appendJsonlEntries(TAB, [final, part, final])
  expect(streaming()).toHaveLength(0)
  expect(jsonlEntriesByTab.value.get(TAB)?.map(e => e.message?.content)).toEqual([[
    { type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Complete' },
  ]])
})

it('appends string deltas to the display copy only, leaving the original frame intact', () => {
  const pending = stub('')
  pending.message!.content = 'Beginning'
  applyStreamingEntry(TAB, pending)
  applyStreamingDelta(TAB, { kind: 'text', msgId: 'm-stalled', blockIdx: 0, appendText: ' and end' })
  vi.advanceTimersByTime(60)
  expect(streaming()[0]?.message?.content).toBe('Beginning and end')
  expect(pending.message!.content).toBe('Beginning')
})
