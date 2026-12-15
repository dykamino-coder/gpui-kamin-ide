import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateRetention } from './retention.mjs'

const MiB = 1024 ** 2
const sample = () => ({
  startup: 6 * MiB, during: 15 * MiB,
  reopens: Array.from({ length: 5 }, () => ({ visibleMs: 42, projectedMs: 50, renderedMs: 65, usedBytes: 9 * MiB })),
})

test('live reattachment requires five timed measurements and bounded page heaps', () => {
  const valid = sample()
  valid.reopens[2].usedBytes += 16 * MiB
  validateRetention(valid)
  valid.reopens[2].usedBytes++
  assert.throws(() => validateRetention(valid), { code: 'REATTACH_HEAP_SPREAD' })
  const missing = sample()
  missing.reopens.pop()
  assert.throws(() => validateRetention(missing), { code: 'REATTACH_SAMPLE_COUNT' })
  const invalid = sample()
  invalid.reopens[1].renderedMs = 49
  assert.throws(() => validateRetention(invalid), { code: 'REATTACH_TIMINGS' })
  const late = sample()
  late.reopens[0].visibleMs = 60
  validateRetention(late)
  for (const value of [NaN, undefined, 0, 66]) {
    late.reopens[0].visibleMs = value
    assert.throws(() => validateRetention(late), { code: 'REATTACH_TIMINGS' })
  }
  for (const value of [NaN, undefined, 0, 128 * MiB]) {
    assert.throws(() => validateRetention({ ...sample(), during: value }), { code: 'PAGE_HEAP' })
  }
})
