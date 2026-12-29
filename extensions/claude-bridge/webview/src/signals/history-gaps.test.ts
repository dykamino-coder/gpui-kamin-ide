//! Resident limits also apply while a page fills the middle of a chat.
import { afterEach, expect, it } from 'vitest'
import { advanceGap, continuesAfter, currentGap, forgetHistory, gapOf, keepReadingPlace, trimGaps, withGaps } from './history-gaps'

const tab = 'breaks'
const rows = (start: number, length: number) => Array.from({ length }, (_, i) => ({
  type: 'user', uuid: 'u' + (start + i), _pos: (start + i) * 10, _posEnd: (start + i + 1) * 10,
}))
const breaks = (held: Parameters<typeof withGaps>[1]) => withGaps(tab, held).flatMap(row => gapOf(row) ?? [])
afterEach(() => forgetHistory(tab))

it('distinguishes adjacent windows, overlapping offsets and missing positions', () => {
  const held = rows(0, 10)
  expect(continuesAfter(tab, held, rows(10, 2))).toBe(true)
  expect(continuesAfter(tab, held, rows(9, 5))).toBe(false)
  expect(continuesAfter(tab, held, [{ type: 'user' }])).toBe(false)
  expect(breaks(held)).toEqual([])
})

it('keeps a reader near the ceiling and makes the released middle pageable', () => {
  const older = rows(0, 16000)
  const tail = rows(20000, 600)
  expect(continuesAfter(tab, older, tail)).toBe(true)
  const held = older.concat(tail)
  const kept = keepReadingPlace(tab, held, 16000, 'u250')!
  expect(kept).toHaveLength(16000)
  expect(kept[250]).toBe(held[250])
  expect(kept.at(-1)).toBe(tail.at(-1))
  const [middle, last] = breaks(kept)
  expect(middle).toMatchObject({ lower: 80000, before: 86000 })
  expect(last).toMatchObject({ lower: 160000, before: 200000 })
  advanceGap(last!, 180000)
  expect(currentGap(last!)).toBe(false)
  trimGaps(tab, tail)
  expect(breaks(held)).toEqual([])
})

it('shows every gap, whatever order they were found in', () => {
  forgetHistory(tab)
  const early = rows(0, 3), middle = rows(10, 3), late = rows(20, 3)
  expect(continuesAfter(tab, middle, late)).toBe(true)
  expect(continuesAfter(tab, early, middle)).toBe(true)
  expect(breaks([...early, ...middle, ...late])).toHaveLength(2)
})

it('shows a gap whose last row became a part of an earlier one', () => {
  forgetHistory(tab)
  const early = rows(0, 3), late = rows(10, 3)
  expect(continuesAfter(tab, early, late)).toBe(true)
  const shown = withGaps(tab, [...early.slice(0, 2), ...late])
  expect(shown.map(row => !!gapOf(row))).toEqual([false, false, true, false, false, false])
  // The part of the chat behind the gap does not begin with it.
  expect(breaks(late)).toEqual([])
})
