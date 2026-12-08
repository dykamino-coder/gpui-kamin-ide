// The host keeps subagent transcripts for a renderer reload. Every resync
// replays them again, and a long session runs many subagents: the cache holds
// each record once and stays inside a slot count and a total record budget.
import { expect, it } from 'vitest'
import { SubagentCache } from './subagent-cache'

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

it('clear drops every slot', () => {
  const cache = new SubagentCache()
  cache.push('a', 'alice', 'a', rows('a', 0, 2))
  cache.clear()
  expect(held(cache)).toEqual([])
})
