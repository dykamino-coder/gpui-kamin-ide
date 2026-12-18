import { effect } from '@preact/signals'
// Loading an archived (out-of-window) compact segment: the window is REPLACED
// with the segment's records, and while that snapshot is on screen live entries
// for the tab are dropped (they belong to the current segment, not this view).
import { describe, it, expect, beforeEach } from 'vitest'
import {
  jsonlEntriesByTab, jsonlSeenUuidsByTab, appendJsonlEntries,
  replaceWindowWithSegment, setArchivedView, archivedViewTs, prependJsonlEntries,
  setHistoryDetached, getJsonlGeneration,
} from './jsonl'
import type { JsonlEntryData } from '../types/jsonl'

const TAB = 't'
const rec = (uuid: string, pos: number, text = 'x'): JsonlEntryData =>
  ({ type: 'user', uuid, _pos: pos, _ord: 999, message: { content: [{ type: 'text', text }] } } as unknown as JsonlEntryData)

const store = () => jsonlEntriesByTab.value.get(TAB) ?? []

beforeEach(() => {
  jsonlEntriesByTab.value = new Map()
  jsonlSeenUuidsByTab.value = new Map()
  setArchivedView(TAB, null)
})

describe('replaceWindowWithSegment', () => {
  it('replaces the resident window with the segment and re-tags _ord ascending', () => {
    appendJsonlEntries(TAB, [rec('live1', 5000), rec('live2', 5100)])
    expect(store()).toHaveLength(2)

    replaceWindowWithSegment(TAB, [rec('old1', 10), rec('old2', 20), rec('old3', 30)])
    expect(store().map((e) => e.uuid)).toEqual(['old1', 'old2', 'old3'])
    expect(store().map((e) => (e as { _ord?: number })._ord)).toEqual([0, 1, 2])
  })

  it('resets the seen-set to exactly the segment (old live uuids forgotten)', () => {
    appendJsonlEntries(TAB, [rec('live1', 5000)])
    replaceWindowWithSegment(TAB, [rec('old1', 10)])
    const seen = jsonlSeenUuidsByTab.value.get(TAB)!
    expect(seen.has('old1')).toBe(true)
    expect(seen.has('live1')).toBe(false)
  })
})

describe('archived-view append gate', () => {
  it('drops live appends while an archived segment is being viewed', () => {
    replaceWindowWithSegment(TAB, [rec('old1', 10), rec('old2', 20)])
    setArchivedView(TAB, '2026-01-01T00:00:00Z')
    expect(archivedViewTs(TAB)).toBe('2026-01-01T00:00:00Z')

    const changed = appendJsonlEntries(TAB, [rec('live-new', 6000)])
    expect(changed).toBe(false)
    expect(store().map((e) => e.uuid)).toEqual(['old1', 'old2']) // view intact
  })

  it('resumes appending once the view returns to Current', () => {
    replaceWindowWithSegment(TAB, [rec('old1', 10)])
    setArchivedView(TAB, 'ts')
    appendJsonlEntries(TAB, [rec('blocked', 6000)])
    expect(store()).toHaveLength(1)

    setArchivedView(TAB, null)
    appendJsonlEntries(TAB, [rec('live-again', 6100)])
    expect(store().map((e) => e.uuid)).toContain('live-again')
  })
})

// INC-2026-0104: an archived segment arrives as its NEWEST page only (the server
// pages history: 200 records / 512 KiB). The rest comes through the scroll-up
// path, which must land in the archived window on screen — not in the buffer
// that holds live rows back until the reader returns to Current.
describe('archived segment: older pages (INC-2026-0104)', () => {
  it('prepends an older page of the archived segment into the visible window', () => {
    appendJsonlEntries(TAB, [rec('live1', 9000)])
    setArchivedView(TAB, 'seg-ts')
    const all = Array.from({ length: 270 }, (_, i) => rec(`old${String(i)}`, 100 + i * 10))
    replaceWindowWithSegment(TAB, all.slice(70)) // the newest 200 of 270
    expect(store()).toHaveLength(200)

    expect(prependJsonlEntries(TAB, all.slice(0, 70))).toBe(true)
    expect(store().map((e) => e.uuid)).toEqual(all.map((e) => e.uuid)) // all 270, in file order
  })

  it('keeps archived pages out of the live rows restored on return to Current', () => {
    appendJsonlEntries(TAB, [rec('live1', 9000)])
    setArchivedView(TAB, 'seg-ts')
    replaceWindowWithSegment(TAB, [rec('old2', 20)])
    prependJsonlEntries(TAB, [rec('old1', 10)])
    appendJsonlEntries(TAB, [rec('live2', 9100)]) // a running turn, held back

    setArchivedView(TAB, null)
    expect(store().map((e) => e.uuid)).toEqual(['live1', 'live2'])
  })
})

it('updates live indicators immediately when entering and leaving the first archive', () => {
  const seen: (string | undefined)[] = []
  const stop = effect(() => { seen.push(archivedViewTs(TAB)) })
  try {
    setArchivedView(TAB, '', '2026-12-03')
    setArchivedView(TAB, null)
    expect(seen).toEqual([undefined, '', undefined])
  } finally { stop() }
})

it('invalidates detached page cursors when returning to the same live segment', () => {
  appendJsonlEntries(TAB, [rec('latest', 9000)])
  const generation = getJsonlGeneration(TAB)
  setHistoryDetached(TAB, true)
  replaceWindowWithSegment(TAB, [rec('older', 10)])
  appendJsonlEntries(TAB, [rec('pending', 9100)])

  setArchivedView(TAB, null)
  expect(store().map(e => e.uuid)).toEqual(['latest', 'pending'])
  expect(getJsonlGeneration(TAB)).toBe(generation + 1)
  setArchivedView(TAB, null)
  expect(getJsonlGeneration(TAB)).toBe(generation + 1)
})

it('releases large tool output while still reading the archive', () => {
  setArchivedView(TAB, '', 'end')
  const block = { type: 'tool_result', content: 'x'.repeat(400000) }
  const row = rec('tool', 1)
  row.message!.content = [block] as never
  appendJsonlEntries(TAB, [row])
  expect(block.content).toHaveLength(16384)
  setArchivedView(TAB, null)
  expect(store().at(-1)?.message?.content).toMatchObject([{ _fullLen: 400000 }])
})
