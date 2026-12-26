// A transcript sent again takes the place of the shown one in one step.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { useBridgeListeners } from './useBridgeListeners'
import { applyStreamingEntry, clearJsonlEntries, forgetJsonlTab, jsonlEntriesByTab, tabOwesHistory } from '../signals/jsonl'
import { segmentIndexByTab, setSegmentIndex } from '../signals/all-segments'
import { completedReplays } from '../signals/tab-load'
import { prepareReplacements } from '../signals/transcript-replacement'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const TAB = 'replaced'
let emit: (name: string, ...args: unknown[]) => void
/** What the tab showed after each change of the store. */
let shown: string[]
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, [...listeners.get(name) ?? [], callback]); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  emit = (name, ...args) => listeners.get(name)!.forEach(fn => fn(...args))
  rows('old-1', 'old-2')
  shown = []
  stop = jsonlEntriesByTab.subscribe(() => shown.push(held()))
  shown.length = 0
})
afterEach(() => {
  stop()
  forgetJsonlTab(TAB)
  for (const cleanup of effects.splice(0)) cleanup()
  vi.useRealTimers()
})

const held = () => (jsonlEntriesByTab.peek().get(TAB) ?? []).map(row => row.uuid).join(' ')
const status = (data: object) => emit('onJsonlStatus', TAB, { status: 'watching', ...data })
const row = (uuid: string, type = 'user') => ({ type, uuid, message: { role: type, content: uuid } })
const rows = (...uuids: string[]) => emit('onJsonlEntries', TAB, uuids.map(uuid => row(uuid)))

it('keeps the rows of a chat until the ones that replace them are all here', () => {
  setSegmentIndex(TAB, { boundaries: [{ ts: 'old' }], counts: [1, 1] })
  status({ compacted: true, replayComplete: false })
  rows('new-1')
  rows('new-2')
  expect(held()).toBe('old-1 old-2')
  expect(segmentIndexByTab.peek().has(TAB)).toBe(true)
  status({ replayComplete: true })
  expect(held()).toBe('new-1 new-2')
  expect(shown, 'no moment without rows, and none with a part of them').toEqual(['new-1 new-2'])
  expect(segmentIndexByTab.peek().has(TAB)).toBe(false)
  expect([completedReplays.has(TAB), tabOwesHistory(TAB)]).toEqual([true, false])
})

it('takes the same rows sent again, and an index that came before them', () => {
  status({ compacted: true })
  setSegmentIndex(TAB, { boundaries: [], counts: [2] })
  rows('old-1', 'old-2')
  status({ replayComplete: true })
  expect(shown).toEqual(['old-1 old-2'])
  expect(segmentIndexByTab.peek().get(TAB)?.counts).toEqual([2])
})

it('shows what came when the end does not: a conversation, not bookkeeping rows', () => {
  status({ compacted: true })
  emit('onJsonlEntries', TAB, [row('mode', 'system')])
  vi.advanceTimersByTime(2_500)
  expect(held()).toBe('old-1 old-2')
  expect(tabOwesHistory(TAB), 'the replay is asked for again').toBe(true)
  rows('new-1')
  expect(held()).toBe('mode new-1')
  rows('new-2')
  expect(held()).toBe('mode new-1 new-2')
})

it('goes empty for a transcript without rows, and at once for another conversation', () => {
  status({ compacted: true })
  expect(held()).toBe('old-1 old-2')
  status({ replayComplete: true })
  expect(held()).toBe('')
  rows('old-3')
  emit('onJsonlStatus', TAB, { status: 'searching', compacted: true })
  expect(held()).toBe('')
})

it('keeps an answer that began to stream meanwhile, and none of the old transcript', () => {
  const answer = (id: string) => ({ type: 'assistant', uuid: `stub-${id}`, __streaming: true, message: { id, role: 'assistant', content: [{ type: 'text', text: id }] } }) as never
  applyStreamingEntry(TAB, answer('before'))
  status({ compacted: true })
  applyStreamingEntry(TAB, answer('after'))
  rows('new-1')
  status({ replayComplete: true })
  expect(held()).toBe('new-1 stub-after')
})

it('waits until the view prepared the new rows, and takes the ones that come meanwhile', () => {
  const prepared: Array<() => void> = []
  const leave = prepareReplacements((_tab, _rows, done) => void prepared.push(done))
  try {
    status({ compacted: true })
    rows('new-1', 'new-2')
    status({ replayComplete: true })
    rows('live')
    vi.advanceTimersByTime(5_000)
    expect(held()).toBe('old-1 old-2')
    expect(prepared).toHaveLength(1)
    prepared[0]!()
    expect(shown).toEqual(['new-1 new-2 live'])
    expect([completedReplays.has(TAB), tabOwesHistory(TAB)]).toEqual([true, false])
  } finally { leave() }
})

it('a tab let go meanwhile waits for nothing', () => {
  status({ compacted: true })
  clearJsonlEntries(TAB)
  rows('new-1')
  expect(held()).toBe('new-1')
})
