import { expect, it } from 'vitest'
import { mergeSegmentIndex } from '../session/segment-index-cache.js'

const child = { id: 'c', parent: null, state: 'running' }

it('keeps the last agent rows and child index when an update leaves them out', () => {
  const first = mergeSegmentIndex(null, { boundaries: [], counts: [1], agentRows: [{ a: 1 }], lists: { rows: [], end: 0 }, childAgents: [child] })
  const next = mergeSegmentIndex(first, { boundaries: [], counts: [2] })
  expect(next).toEqual({ boundaries: [], counts: [2], agentRows: [{ a: 1 }], lists: { rows: [], end: 0 }, childAgents: [child] })
  // A newer child index replaces the old one; a new conversation drops it.
  expect(mergeSegmentIndex(next, { boundaries: [], counts: [3], childAgents: [] })?.childAgents).toEqual([])
  expect(mergeSegmentIndex(next, null)).toBeNull()
})
