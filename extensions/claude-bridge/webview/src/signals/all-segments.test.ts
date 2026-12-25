import { beforeEach, expect, it } from 'vitest'
import { dropSegmentIndex, segmentIndexByTab, setSegmentIndex } from './all-segments'
import type { ChildAgentRecord } from '@kamin/bridge-client/chat-view'

const child = (state: string): ChildAgentRecord[] => [{ id: 'a1', parent: null, call: 'toolu_A', state }] as ChildAgentRecord[]
// Each announcement arrives parsed afresh from the wire: equal, never the same objects.
const announce = (state: string) => setSegmentIndex('tab', { boundaries: [{ ts: 't1' }], counts: [3, 2], childAgents: child(state) })

beforeEach(() => dropSegmentIndex('tab'))

it('publishes nothing for an index equal to the one held, so the agents panel does not re-render', () => {
  announce('running')
  const held = segmentIndexByTab.value
  announce('running')
  announce('running')
  expect(segmentIndexByTab.value).toBe(held)
})

it('publishes a changed field, keeping the reference of every field that did not change', () => {
  announce('running')
  const before = segmentIndexByTab.value.get('tab')!
  announce('completed')
  const after = segmentIndexByTab.value.get('tab')!
  expect(after.childAgents?.[0]?.state).toBe('completed')
  expect(after.boundaries).toBe(before.boundaries)
  expect(after.counts).toBe(before.counts)
})

it('keeps the last agent metadata when an index comes without it', () => {
  announce('running')
  const rows = segmentIndexByTab.value.get('tab')!.childAgents
  setSegmentIndex('tab', { boundaries: [{ ts: 't1' }], counts: [3, 2] })
  expect(segmentIndexByTab.value.get('tab')!.childAgents).toBe(rows)
})
