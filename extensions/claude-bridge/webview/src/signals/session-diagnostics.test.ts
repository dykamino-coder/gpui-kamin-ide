import { afterEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, applyStreamingEntry, clearJsonlEntries, collectSessionDiag, forgetJsonlTab } from './jsonl'
import type { JsonlEntryData } from '../types/jsonl'

const a = 'diag-a'
const b = 'diag-b'
const row = (text: string, block = false): JsonlEntryData => ({
  type: 'user', uuid: 'same', _ord: 7, parentUuid: 'parent',
  message: { role: 'user', content: block ? [{ type: 'text', text }] : text },
})
function duplicate(tab: string, text: string, block = false) {
  const entry = row(text, block)
  appendJsonlEntries(tab, [entry, entry])
}
afterEach(() => { forgetJsonlTab(a); forgetJsonlTab(b) })

it('reports only the selected transcript, even with matching UUIDs', () => {
  duplicate(a, 'first')
  duplicate(b, 'other', true)
  expect(collectSessionDiag(a)).toMatchObject({
    storeCount: 1, seenUuids: 1,
    store: [{ uuid: 'same', parentUuid: 'parent', preview: 'first' }],
    drops: [{ uuid: 'same', ord: 7, reason: 'uuid-dup', preview: 'first' }],
  })
  expect(collectSessionDiag(b)).toMatchObject({ drops: [{ preview: 'other' }] })
})

it('discards previews on transcript replacement and tab reuse', () => {
  duplicate(a, 'before')
  clearJsonlEntries(a)
  expect(collectSessionDiag(a)).toMatchObject({ drops: [] })
  duplicate(a, 'after')
  forgetJsonlTab(a)
  expect(collectSessionDiag(a)).toMatchObject({ drops: [] })
})

it('keeps the latest 400 previews in order across wraps without mutating an earlier report', () => {
  const text = 'Б'.repeat(100)
  duplicate(a, text, true)
  const first = collectSessionDiag(a)
  duplicate(b, 'quiet')
  appendJsonlEntries(a, Array.from({ length: 870 }, (_, i) => row(String(i))))
  expect(collectSessionDiag(b)).toMatchObject({ drops: [{ preview: 'quiet' }] })
  expect(first).toMatchObject({ drops: [{ preview: text.slice(0, 80) }] })
  expect(collectSessionDiag(a)).toMatchObject({
    drops: Array.from({ length: 400 }, (_, i) => ({ preview: String(470 + i) })),
  })
})

it('does not split a surrogate pair at the preview boundary or stringify a tool result', () => {
  const prefix = 'x'.repeat(79)
  duplicate(a, prefix + '🐾', true)
  appendJsonlEntries(a, [{
    type: 'user', uuid: 'same',
    message: { role: 'user', content: [{ type: 'tool_result', content: 'not a preview' }] },
  }])
  expect(collectSessionDiag(a)).toMatchObject({
    store: [{ preview: prefix }],
    drops: [{ preview: prefix }, { preview: '' }],
  })
})

it('attributes expired streams to their own tab even when two tabs reuse a message ID', () => {
  vi.useFakeTimers()
  try {
    const stub = (text: string): JsonlEntryData => ({
      type: 'assistant', __streaming: true, uuid: 'stream-shared',
      message: { id: 'shared', role: 'assistant', content: [{ type: 'text', text }] },
    })
    applyStreamingEntry(a, stub(''))
    applyStreamingEntry(b, stub('in progress'))
    vi.advanceTimersByTime(30_000)
    expect(collectSessionDiag(a)).toMatchObject({ drops: [{ reason: 'orphan-stub-empty', msgId: 'shared' }] })
    expect(collectSessionDiag(b)).toMatchObject({ drops: [], storeCount: 1 })
  } finally {
    vi.useRealTimers()
  }
})
