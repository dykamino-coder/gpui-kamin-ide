// The host keeps subagent transcripts for a renderer reload. Every resync
// replays them again, and a long session runs many subagents: the cache holds
// each record once and stays inside a slot count and a total record budget.
import { expect, it } from 'vitest'
import { SubagentCache } from '../host/subagent-cache.js'

const rows = (agent: string, from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ uuid: `${agent}-${from + i}`, _pos: from + i }))
const held = (cache: SubagentCache) => [...cache].map(([key, slot]) => [key, slot.entries.length])

it('a replayed record is held once', () => {
  const cache = new SubagentCache()
  cache.push('a', 'alice', 'a', rows('a', 0, 3))
  cache.push('a', 'alice', 'a', rows('a', 0, 3))
  cache.push('a', 'alice', 'a', rows('a', 2, 2))
  expect(held(cache)).toEqual([['a', 4]])
})

it('keeps at most the slot count, dropping the agent heard from least recently', () => {
  const cache = new SubagentCache({ maxSlots: 2, maxRecords: 1000, maxPerSlot: 100 })
  cache.push('a', 'alice', 'a', rows('a', 0, 1))
  cache.push('b', 'bob', 'b', rows('b', 0, 1))
  cache.push('a', 'alice', 'a', rows('a', 1, 1))
  cache.push('c', 'carol', 'c', rows('c', 0, 1))
  expect(held(cache)).toEqual([['a', 2], ['c', 1]])
})

it('keeps the total record count inside its budget across slots', () => {
  const cache = new SubagentCache({ maxSlots: 10, maxRecords: 5, maxPerSlot: 4 })
  cache.push('a', 'alice', 'a', rows('a', 0, 3))
  cache.push('b', 'bob', 'b', rows('b', 0, 3))
  expect(held(cache)).toEqual([['b', 3]])
  cache.push('b', 'bob', 'b', rows('b', 3, 3))
  // One slot keeps its newest records within its own cap.
  expect(held(cache)).toEqual([['b', 4]])
  expect([...cache][0]![1].entries.map(r => r.uuid)).toEqual(['b-2', 'b-3', 'b-4', 'b-5'])
})

it('ignores old pages before serialization and does not promote inactive agents', () => {
  const cache = new SubagentCache({ maxSlots: 2, maxRecords: 10, maxPerSlot: 3 })
  cache.push('a', 'a', 'a', rows('a', 0, 6))
  cache.push('b', 'b', 'b', rows('b', 0, 1))
  let measured = 0
  cache.push('a', 'a', 'a', rows('a', 0, 6).map(row => ({ ...row, toJSON() { measured++; return row } })))
  expect(measured).toBe(0)
  expect([...cache][0]![1].entries).toEqual(rows('a', 3, 3))
  cache.push('c', 'c', 'c', rows('c', 0, 1))
  expect(held(cache)).toEqual([['b', 1], ['c', 1]])
})

it('merges gaps in file order and obeys a smaller global limit even with one agent', () => {
  const cache = new SubagentCache({ maxSlots: 2, maxRecords: 3, maxPerSlot: 6 })
  const add = (...positions: number[]) => cache.push('a', 'a', 'a', positions.map(_pos => ({ _pos })))
  add(2, 6)
  add(5, 1, 4)
  expect([...cache][0]![1].entries.map(row => row._pos)).toEqual([4, 5, 6])
  add(7, 6, 1)
  expect([...cache][0]![1].entries.map(row => row._pos)).toEqual([5, 6, 7])
})

it('keeps byte charges aligned after a late page and preserves the live tail', () => {
  const row = (_pos: number) => ({ _pos, text: 'я'.repeat(_pos) })
  const slotBytes = Buffer.byteLength(JSON.stringify(row(3)) + JSON.stringify(row(4)))
  const cache = new SubagentCache({ maxSlots: 2, maxRecords: 8, maxPerSlot: 8, slotBytes })
  for (const n of [3, 1, 2, 4, 1]) cache.push('a', 'a', 'a', [row(n)])
  expect([...cache][0]![1].entries).toEqual([row(3), row(4)])
})

it('replaces only the rewritten file and releases its record budget', () => {
  const cache = new SubagentCache({ maxSlots: 2, maxRecords: 4, maxPerSlot: 3 })
  const add = (rev: string, n: number) =>
    cache.push('a', 'worker', 'a', rows(rev, 0, n).map(row => ({ ...row, _agentRev: rev })))
  add('old', 3)
  cache.push('b', 'worker', 'b', rows('b', 0, 1))
  add('new', 1)
  add('new', 2)
  expect(held(cache)).toEqual([['b', 1], ['a', 2]])
  expect([...cache][1]![1].entries.map(row => row.uuid)).toEqual(['new-0', 'new-1'])
})

it('clear drops every slot', () => {
  const cache = new SubagentCache()
  cache.push('a', 'alice', 'a', rows('a', 0, 2))
  cache.clear()
  expect(held(cache)).toEqual([])
})

it('limits UTF-8 bytes per file and across agents without breaking deduplication', () => {
  const row = (uuid: string) => ({ uuid, text: 'я🚀'.repeat(10) })
  const bytes = Buffer.byteLength(JSON.stringify(row('1')))
  const cache = new SubagentCache({ maxSlots: 8, maxRecords: 10, maxPerSlot: 5, slotBytes: 2 * bytes, totalBytes: 3 * bytes })
  const add = (slot: string, ...ids: string[]) => cache.push(slot, slot, slot, ids.map(row))
  add('a', '1', '2', '3')
  add('a', '3', '1')
  expect([...cache][0]![1].entries).toEqual([row('3'), row('1')])
  cache.push('a', 'a', 'a', [{ uuid: '4', text: 'x'.repeat(3 * bytes) }])
  expect(held(cache)).toEqual([['a', 2]])
  add('b', '1')
  expect(held(cache)).toEqual([['a', 2], ['b', 1]])
  add('b', '2')
  expect(held(cache)).toEqual([['b', 2]])
  cache.clear()
  add('a', '1', '2')
  add('b', '1')
  expect(held(cache)).toEqual([['a', 2], ['b', 1]])
})
