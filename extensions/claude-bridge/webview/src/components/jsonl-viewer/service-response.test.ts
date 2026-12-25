import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { entryIsVisible } from './prepare-jsonl-entries'

const ctx = { toolResults: undefined, isLatestSegment: true, chainUuids: null }
it.each([undefined, false, true])('hides service responses with streaming=%s in either content shape', (__streaming) => {
  for (const content of ['No response requested.', [{ type: 'text', text: 'No response requested.' }]]) {
    expect(entryIsVisible({ type: 'assistant', __streaming, message: { role: 'assistant', content } } as JsonlEntryData, ctx)).toBe(false)
  }
})

it('keeps live empty stubs and real answers, even when they quote the service response', () => {
  for (const content of [[], [{ type: 'text', text: 'I saw "No response requested." in the log.' }]]) {
    expect(entryIsVisible({ type: 'assistant', __streaming: true, message: { role: 'assistant', content } } as JsonlEntryData, ctx)).toBe(true)
  }
})
