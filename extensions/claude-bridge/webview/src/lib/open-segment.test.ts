import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { DisplaySegment } from '../signals/compact-segments'
import { archivedViewTs, setArchivedView } from '../signals/jsonl'
import { activeTabId } from '../signals/tabs'
import { openDisplaySegment, retrySegmentNav, SEGMENT_LOAD_TIMEOUT_MS } from './open-segment'
import { segmentNavByTab, settleSegmentNav } from '../signals/segment-nav'

const TAB = 'tab-seg'
const old: DisplaySegment = { key: 'old', ts: '2026-11-01T00:00:00Z', fromTs: '2026-11-01T00:00:00Z', toTs: '2026-11-02T00:00:00Z', resident: false, isLatest: false, residentIdx: -1 }
const latest: DisplaySegment = { key: 'cur', ts: '2026-11-02T00:00:00Z', fromTs: '2026-11-02T00:00:00Z', toTs: '', resident: true, isLatest: true, residentIdx: 0 }

function bridge(over: Partial<Record<'loadSegment' | 'requestJsonlReplay', () => void>> = {}) {
  return { loadSegment: vi.fn(over.loadSegment ?? (() => {})), requestJsonlReplay: vi.fn(over.requestJsonlReplay ?? (() => {})) }
}
const api = (b: ReturnType<typeof bridge>) => b as unknown as KaminBridgeApi

beforeEach(() => { vi.useFakeTimers(); activeTabId.value = TAB })
afterEach(() => {
  setArchivedView(TAB, null)
  settleSegmentNav(TAB)
  activeTabId.value = null
  vi.useRealTimers()
})

it('a segment that cannot be asked for says why, keeps what was shown and offers the same transition again', () => {
  const b = bridge({ loadSegment: () => { throw new Error('host offline') } })
  openDisplaySegment(api(b), old, 2)
  expect(archivedViewTs(TAB), 'the reader keeps the view they had').toBeUndefined()
  const nav = segmentNavByTab.value.get(TAB)
  expect(nav?.status).toBe('failed')
  expect(nav?.reason).toContain('host offline')
  b.loadSegment.mockImplementation(() => {})
  retrySegmentNav(api(b), TAB)
  expect(b.loadSegment).toHaveBeenCalledTimes(2)
  expect(b.loadSegment).toHaveBeenLastCalledWith(TAB, old.fromTs, old.toTs)
  expect(segmentNavByTab.value.get(TAB)?.status).toBe('loading')
})

it('a segment whose page never comes fails visibly instead of hanging in an empty archived view', () => {
  const b = bridge()
  openDisplaySegment(api(b), old, 2)
  expect(archivedViewTs(TAB)).toBe(old.fromTs)
  expect(segmentNavByTab.value.get(TAB)?.status).toBe('loading')
  vi.advanceTimersByTime(SEGMENT_LOAD_TIMEOUT_MS + 1)
  expect(segmentNavByTab.value.get(TAB)?.status).toBe('failed')
  expect(archivedViewTs(TAB)).toBeUndefined()
})

it('the page that arrives ends the transition', () => {
  const b = bridge()
  openDisplaySegment(api(b), old, 2)
  settleSegmentNav(TAB, old.fromTs, old.toTs)
  expect(segmentNavByTab.value.get(TAB)).toBeUndefined()
  vi.advanceTimersByTime(SEGMENT_LOAD_TIMEOUT_MS + 1)
  expect(segmentNavByTab.value.get(TAB)).toBeUndefined()
})

it('going back to Current when the replay cannot be asked for is a visible failure with retry', () => {
  setArchivedView(TAB, old.fromTs)
  const b = bridge({ requestJsonlReplay: () => { throw new Error('no connection') } })
  openDisplaySegment(api(b), latest, 2)
  const nav = segmentNavByTab.value.get(TAB)
  expect(nav?.status).toBe('failed')
  expect(nav?.reason).toContain('no connection')
  b.requestJsonlReplay.mockImplementation(() => {})
  retrySegmentNav(api(b), TAB)
  expect(b.requestJsonlReplay).toHaveBeenCalledTimes(2)
  expect(segmentNavByTab.value.get(TAB)).toBeUndefined()
})

it('settles the requested range only once and rolls overlapping timeouts back to the last loaded range', () => {
  const b = api(bridge())
  openDisplaySegment(b, old, 3)
  expect(settleSegmentNav(TAB, old.fromTs, 'other')).toBe(false)
  expect(settleSegmentNav(TAB, old.fromTs, old.toTs)).toBe(true)
  expect(settleSegmentNav(TAB, old.fromTs, old.toTs)).toBe(false)
  openDisplaySegment(b, { ...old, fromTs: 'middle' }, 3)
  openDisplaySegment(b, { ...old, fromTs: 'last' }, 3)
  vi.advanceTimersByTime(SEGMENT_LOAD_TIMEOUT_MS)
  expect(archivedViewTs(TAB)).toBe(old.fromTs)
})
