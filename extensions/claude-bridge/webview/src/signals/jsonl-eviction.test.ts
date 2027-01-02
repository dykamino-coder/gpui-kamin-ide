// The budget of all histories together holds while the user stays in one chat.
import { beforeEach, expect, it } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { rowsArrived, sweepTabMemory } from './jsonl-eviction'
import { jsonlEntriesByTab, tabNeedsRefill } from './jsonl'
import { dropRows, heldRows, replaceRows } from './jsonl-store'
import { activeTabId } from './tabs'

const row = { type: 'user' } as JsonlEntryData
const hold = (tab: string, rows: number) => replaceRows(tab, Array<JsonlEntryData>(rows).fill(row))
const held = () => [...jsonlEntriesByTab.value.values()].reduce((sum, rows) => sum + rows.length, 0)
const names = Array.from({ length: 15 }, (_, i) => 'tab-' + i)

beforeEach(() => {
  for (const tab of [...jsonlEntriesByTab.value.keys()]) dropRows(tab)
  activeTabId.value = 'tab-0'
  for (const tab of names) { hold(tab, 4000); rowsArrived(tab, 0) }
  sweepTabMemory('tab-0')
})

it('lets the oldest background history go when working chats grow past the budget', () => {
  expect(held()).toBe(60_000)
  const working = names.slice(3)
  for (let step = 1; step <= 5; step++) {
    for (const tab of working) { hold(tab, 4000 + step * 100); rowsArrived(tab, 100) }
  }
  expect(held()).toBeLessThanOrEqual(60_000)
  expect(heldRows('tab-1')).toHaveLength(0)
  expect(tabNeedsRefill('tab-1')).toBe(true)
  // The open chat and the one that answers keep theirs, however old the open one is.
  expect(heldRows('tab-0')).toHaveLength(4000)
  expect(heldRows('tab-14')).toHaveLength(4500)
})

it('does not look over every tab at each row', () => {
  hold('tab-14', 4500)
  for (let i = 0; i < 400; i++) rowsArrived('tab-14', 1)
  expect(held()).toBe(60_500)
})