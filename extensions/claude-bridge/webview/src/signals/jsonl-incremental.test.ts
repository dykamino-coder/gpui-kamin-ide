// The cost of taking in new chat data depends on the new data, not on the
// window already held (W28: a stream frame; W29: a batch of new rows).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { appendJsonlEntries, applyStreamingEntry, applyStreamingDelta, clearJsonlEntries, getJsonlEntries } from './jsonl'
import { activeTabId } from './tabs'
import { orderEntries } from '@kamin/bridge-client/session/order-entries'
import type { JsonlEntryData } from '../types/jsonl'

let n = 0
let TAB = ''
vi.useFakeTimers()
beforeEach(() => {
  TAB = `incr-${String(++n)}`
  activeTabId.value = TAB
  clearJsonlEntries(TAB)
})

const stub = (msgId: string): JsonlEntryData =>
  ({ type: 'assistant', uuid: `stream-${msgId}`, __streaming: true,
    message: { id: msgId, role: 'assistant', content: [{ type: 'text', text: '' }] } }) as unknown as JsonlEntryData

let reads = 0
/** A row that counts every property read once `counting` is on. */
let counting = false
function watched(row: Record<string, unknown>): JsonlEntryData {
  return new Proxy(row, { get(target, key, receiver) { if (counting) reads++; return Reflect.get(target, key, receiver) } }) as unknown as JsonlEntryData
}
const row = (i: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: i % 2 ? 'assistant' : 'user',
  uuid: `${TAB}-u${i}`,
  parentUuid: i > 0 ? `${TAB}-u${i - 1}` : undefined,
  _pos: i * 10,
  timestamp: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
  message: i % 2 ? { id: `${TAB}-m${i}`, role: 'assistant', content: [{ type: 'text', text: `a${i}` }] } : { role: 'user', content: `q${i}` },
  ...extra,
})

describe('a stream frame', () => {
  it('ignores a late delta after a final frame while waiting for the canonical row', () => {
    const msgId = TAB + '-final'
    applyStreamingEntry(TAB, stub(msgId))
    applyStreamingEntry(TAB, { ...stub(msgId), __streaming: false })
    const before = getJsonlEntries(TAB)
    expect(before[0]?.__streaming).toBe(false)
    applyStreamingDelta(TAB, { msgId, blockIdx: 0, appendText: 'late', kind: 'text' })
    vi.advanceTimersByTime(100)
    expect(getJsonlEntries(TAB)).toBe(before)
    expect(before[0]?.message?.content).toEqual([{ type: 'text', text: '' }])
  })

  it('re-points only the stub whose text grew', () => {
    applyStreamingEntry(TAB, stub(`${TAB}-a`))
    applyStreamingEntry(TAB, stub(`${TAB}-b`))
    const before = getJsonlEntries(TAB)
    const b = before.find((e) => e.message?.id === `${TAB}-b`)
    applyStreamingDelta(TAB, { msgId: `${TAB}-a`, blockIdx: 0, appendText: 'hello', kind: 'text' })
    vi.advanceTimersByTime(100)
    const after = getJsonlEntries(TAB)
    expect(after).not.toBe(before)
    expect(after.find((e) => e.message?.id === `${TAB}-a`)).not.toBe(before.find((e) => e.message?.id === `${TAB}-a`))
    expect(after.find((e) => e.message?.id === `${TAB}-b`), 'an unchanged stub keeps its object').toBe(b)
  })
})

describe('a batch of new rows', () => {
  it('does not read the rows already held when it simply continues the conversation', () => {
    appendJsonlEntries(TAB, Array.from({ length: 400 }, (_, i) => watched(row(i))))
    reads = 0
    counting = true
    try {
      appendJsonlEntries(TAB, Array.from({ length: 4 }, (_, i) => row(400 + i)) as unknown as JsonlEntryData[])
    } finally { counting = false }
    expect(reads, 'held rows read while appending a continuation').toBe(0)
    expect(getJsonlEntries(TAB).map((e) => e.uuid).slice(-5)).toEqual([399, 400, 401, 402, 403].map((i) => `${TAB}-u${i}`))
  })

  it('still orders the window when the new rows do not continue it', () => {
    appendJsonlEntries(TAB, Array.from({ length: 6 }, (_, i) => row(i + 2)) as unknown as JsonlEntryData[])
    // An earlier row arrives late; a missing parent arrives after its child.
    appendJsonlEntries(TAB, [row(1)] as unknown as JsonlEntryData[])
    appendJsonlEntries(TAB, [row(0)] as unknown as JsonlEntryData[])
    const got = getJsonlEntries(TAB)
    expect(got.map((e) => e.uuid)).toEqual(orderEntries(got.slice()).map((e) => e.uuid))
    expect(got.map((e) => e.uuid)).toEqual(Array.from({ length: 8 }, (_, i) => `${TAB}-u${i}`))
  })

  it('a parent that arrives after its child moves before it even when its key is the newest', () => {
    appendJsonlEntries(TAB, [row(0), row(1), row(2, { parentUuid: `${TAB}-late` })] as unknown as JsonlEntryData[])
    appendJsonlEntries(TAB, [row(3, { uuid: `${TAB}-late`, parentUuid: undefined })] as unknown as JsonlEntryData[])
    const uuids = getJsonlEntries(TAB).map((e) => e.uuid)
    expect(uuids.indexOf(`${TAB}-late`)).toBeLessThan(uuids.indexOf(`${TAB}-u2`))
  })

  it('a new part of an answer already held folds into it', () => {
    appendJsonlEntries(TAB, Array.from({ length: 10 }, (_, i) => row(i)) as unknown as JsonlEntryData[])
    const part = row(11, { uuid: `${TAB}-part`, message: { id: `${TAB}-m3`, role: 'assistant', content: [{ type: 'text', text: 'more' }] } })
    appendJsonlEntries(TAB, [part] as unknown as JsonlEntryData[])
    const got = getJsonlEntries(TAB)
    expect(got.filter((e) => e.message?.id === `${TAB}-m3`)).toHaveLength(1)
    expect(got).toHaveLength(10)
  })
})
