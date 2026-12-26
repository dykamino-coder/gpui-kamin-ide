// INC-2026-0177: a chat left open for a week kept 4000 records whatever their
// size, 80 MB and more. At the end of a chat only the current turn and a margin
// stay, bounded by the number of records and by their size.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { dropSegmentIndex, segmentIndexByTab, setSegmentIndex } from './all-segments'
import { appendJsonlEntries, clearJsonlEntries, forgetJsonlTab, jsonlEntriesByTab, setArchivedView, STORE_WINDOW } from './jsonl'
import { MARGIN_CHARS, MARGIN_ROWS, recordChars, restingStart, restLeftTabs, restTab, TURN_CHARS } from './resting-tail'
import { tabScrollMemory } from './scroll-memory'
import { activeTabId } from './tabs'

const TAB = 'tab'
let pos = 0
const row = (type: 'user' | 'assistant', content: unknown, extra: object = {}) =>
  ({ type, uuid: `u${++pos}`, _pos: pos, timestamp: new Date(1.8e12 + pos * 1000).toISOString(),
    message: { role: type, content, ...(type === 'assistant' && { id: `m${pos}` }) }, ...extra }) as unknown as JsonlEntryData
const text = (chars = 40) => [{ type: 'text', text: 'x'.repeat(chars) }]
/** A prompt and `steps` records of the answer, `chars` characters each. */
const turn = (steps: number, chars = 40) =>
  [row('user', `request ${pos}`), ...Array.from({ length: steps }, () => row('assistant', text(chars)))]
const turns = (count: number, steps: number, chars?: number) => Array.from({ length: count }, () => turn(steps, chars)).flat()
const held = () => jsonlEntriesByTab.value.get(TAB) ?? []
const heldChars = () => held().reduce((sum, entry) => sum + recordChars(entry), 0)

beforeEach(() => {
  forgetJsonlTab(TAB)
  segmentIndexByTab.value = new Map()
  dropSegmentIndex(TAB)
  tabScrollMemory.clear()
  activeTabId.value = TAB
  pos = 0
})

it('lets go of the history of the chats that were left, and of no other', () => {
  vi.useFakeTimers()
  const [left, middle] = ['left', 'middle']
  for (const tab of [left, middle, TAB]) {
    activeTabId.value = tab // shown while its replay came
    appendJsonlEntries(tab, turns(100, 9))
  }
  tabScrollMemory.set(middle, { scrollTop: 900, atBottom: false })
  const sizes = () => [left, middle, TAB].map((tab) => jsonlEntriesByTab.value.get(tab)?.length)
  restLeftTabs()
  expect(sizes()).toEqual([1000, 1000, 1000])
  vi.runAllTimers()
  expect(sizes()).toEqual([MARGIN_ROWS + 10, 1000, 1000])
  // The next switch looks again.
  activeTabId.value = left
  restLeftTabs()
  vi.runAllTimers()
  expect(sizes()).toEqual([MARGIN_ROWS + 10, 1000, MARGIN_ROWS + 10])
  vi.useRealTimers()
  forgetJsonlTab(left)
  forgetJsonlTab(middle)
})

describe('the first record to keep', () => {
  it('keeps the current turn and whole turns up to the margin', () => {
    const rows = turns(100, 9)
    const start = restingStart(rows)
    expect(rows.length - start).toBe(MARGIN_ROWS + 10)
    expect(rows[start]!.type).toBe('user')
  })

  it('counts size as well as number: few large records leave a short margin', () => {
    const rows = turns(40, 4, 100_000)
    const start = restingStart(rows)
    // The current turn (5 records) and the two whole turns that fit the margin.
    expect(rows.length - start).toBe(15)
  })

  it('keeps a part of the turn before when the whole one is over the margin', () => {
    const rows = [...turn(3000), ...turn(9)]
    expect(rows.length - restingStart(rows)).toBe(MARGIN_ROWS + 10)
  })

  it('keeps a long current turn whole', () => {
    const rows = [...turns(20, 20), ...turn(3000)]
    expect(rows.length - restingStart(rows)).toBeGreaterThan(3000)
  })

  it('cuts a current turn over the limits of number and size', () => {
    expect(turn(STORE_WINDOW + 1000).length).toBeGreaterThan(STORE_WINDOW)
    const many = turn(STORE_WINDOW + 1000)
    expect(many.length - restingStart(many)).toBe(STORE_WINDOW)
    const large = turn(400, 100_000)
    const kept = large.slice(restingStart(large)).reduce((sum, entry) => sum + recordChars(entry), 0)
    expect(kept).toBeLessThanOrEqual(TURN_CHARS)
    expect(kept).toBeGreaterThan(TURN_CHARS * 0.9)
  })

  it('never takes a record the screen needs, and does nothing without a known place', () => {
    const rows = turns(100, 9)
    expect(restingStart(rows, 300)).toBe(300)
    expect(restingStart(rows, -1)).toBe(0)
  })

  it('keeps a full window that holds no start of a turn, or only one', () => {
    expect(restingStart(turn(STORE_WINDOW).slice(1))).toBe(0)
    expect(restingStart([...turn(190).slice(1), ...turn(3000)])).toBe(0)
  })

  it('leaves a history not worth a new render alone', () => {
    expect(restingStart(turns(39, 9))).toBe(0)
  })

  it('does not take the task of a child agent for the start of the turn', () => {
    const rows = [...turns(50, 9), row('user', 'request'), ...Array.from({ length: 300 }, () => row('assistant', text())),
      row('user', 'task of an agent', { isSidechain: true }), ...turn(0).slice(1), row('assistant', text())]
    expect(rows.length - restingStart(rows)).toBeGreaterThan(300)
  })
})

describe('letting go', () => {
  it('admits the released records again when a page brings them back', () => {
    const rows = turns(100, 9)
    appendJsonlEntries(TAB, rows)
    expect(restTab(TAB)).toBe(true)
    expect(held()).toHaveLength(MARGIN_ROWS + 10)
    appendJsonlEntries(TAB, rows)
    expect(held()).toHaveLength(rows.length)
  })

  it('waits for the server to list the tasks of the released records', () => {
    const plan = row('assistant', [{ type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [] } }])
    appendJsonlEntries(TAB, [...turns(1, 9), plan, ...turns(100, 9)])
    expect(restTab(TAB)).toBe(false)
    const index = { boundaries: [], counts: [], lists: { rows: [plan], end: plan._pos! + 1 } }
    segmentIndexByTab.value = new Map([[TAB, index]])
    expect(restTab(TAB)).toBe(true)
  })

  it('INC-2026-0227: a failed call does not hold the history until the lists change', () => {
    const failed = row('user', [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'No such tool available' }])
    const rows = [...turns(1, 9), failed, ...turns(100, 9)]
    appendJsonlEntries(TAB, rows)
    const index = { boundaries: [], counts: [] }
    setSegmentIndex(TAB, { ...index, lists: { rows: [], end: 1 } })
    expect(restTab(TAB)).toBe(false)
    const published = segmentIndexByTab.value
    setSegmentIndex(TAB, { ...index, listsReadTo: pos })
    expect(restTab(TAB)).toBe(true)
    expect(held()).toHaveLength(MARGIN_ROWS + 10)
    expect(segmentIndexByTab.value, 'the panels are not told of a place').toBe(published)
  })

  it('leaves an archived part the reader opened alone', () => {
    appendJsonlEntries(TAB, turns(100, 9))
    setArchivedView(TAB, '2026-01-01T00:00:00Z')
    expect(restTab(TAB)).toBe(false)
  })
})

describe('a chat in the background', () => {
  const week = (steps: number, chars: number, count: number) => {
    let most = 0
    for (let i = 0; i < count; i++) {
      appendJsonlEntries(TAB, turn(steps, chars))
      most = Math.max(most, heldChars())
    }
    return most
  }
  beforeEach(() => { activeTabId.value = 'another' })

  it('holds a bounded number of records however long it runs', () => {
    week(9, 40, 1000)
    expect(held().length).toBeLessThanOrEqual(2 * MARGIN_ROWS + 60)
  })

  it('holds a bounded size of large records', () => {
    expect(week(9, 20_000, 300)).toBeLessThanOrEqual(3.5 * MARGIN_CHARS)
  })

  it('keeps the place of a reader who left it in the middle', () => {
    tabScrollMemory.set(TAB, { scrollTop: 100, atBottom: false })
    appendJsonlEntries(TAB, turns(100, 9))
    expect(held()).toHaveLength(1000)
  })

  it('measures a tab again after its transcript was replaced', () => {
    week(9, 40, 100)
    clearJsonlEntries(TAB)
    appendJsonlEntries(TAB, turns(100, 9))
    expect(held().length).toBeLessThanOrEqual(2 * MARGIN_ROWS + 60)
  })
})
