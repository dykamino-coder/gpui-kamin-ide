import { expect, it, vi } from 'vitest'
import { compactionAfter, endsCompaction } from '../transcript.js'

it('keeps the start and the highest count until the last marker', () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(1_000)
  const first = compactionAfter(undefined, { __compaction: true, __streaming: true })
  expect(first).toEqual({ started: 1_000, tokens: 0 })
  const counted = compactionAfter(first, { __compaction: true, __streaming: true, __compactionTokens: 40 })
  expect(counted).toEqual({ started: 1_000, tokens: 40 })
  expect(compactionAfter(counted, { __compaction: true, __streaming: true })).toBe(counted)
  expect(compactionAfter(counted, { __compaction: true, __streaming: false })).toBeUndefined()
})

it('ends with the rows a compaction leaves', () => {
  expect(endsCompaction({ type: 'system', subtype: 'compact_boundary' })).toBe(true)
  expect(endsCompaction({ type: 'user', isCompactSummary: true })).toBe(true)
  expect(endsCompaction({ type: 'system', subtype: 'api_error' })).toBe(false)
})
