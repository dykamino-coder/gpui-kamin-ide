// One ordering rule for every client: a program that orders transcript rows
// with the library's orderEntries and this view's store (appendJsonlEntries)
// show the same order, one case per rule — file position, one time scale for
// a mixed window, and a parent before its child.
import { orderEntries } from '@kamin/bridge-client/session/order-entries'
import { beforeEach, expect, it } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { appendJsonlEntries, clearJsonlEntries, getJsonlEntries } from './jsonl'
import { activeTabId } from './tabs'

const TAB = 'order-parity'
const at = (s: string) => `2026-07-21T14:${s}.000Z`

interface Row { uuid: string; parentUuid?: string; timestamp?: string; _pos?: number; _ord?: number }
const record = ({ uuid, ...rest }: Row) =>
  ({ type: 'user', uuid, message: { role: 'user', content: `text ${uuid}` }, ...rest }) as unknown as JsonlEntryData

beforeEach(() => {
  activeTabId.value = TAB
  clearJsonlEntries(TAB)
})

function bothOrders(rows: Row[]): { sdk: string[]; view: string[] } {
  const records = rows.map(record)
  const sdk = orderEntries(records.map((r) => ({ ...r }))).map((r) => r.uuid!)
  appendJsonlEntries(TAB, records)
  const view = getJsonlEntries(TAB).map((r) => r.uuid!)
  return { sdk, view }
}

it('file position: positioned rows go in file order whatever their time', () => {
  const { sdk, view } = bothOrders([
    { uuid: 'b', _pos: 200, timestamp: at('00:01') },
    { uuid: 'a', _pos: 100, timestamp: at('00:05') },
    { uuid: 'c', _pos: 300, timestamp: at('00:00') },
  ])
  expect(sdk).toEqual(['a', 'b', 'c'])
  expect(view).toEqual(sdk)
})

it('a mixed window: one time scale for every row, not unpositioned rows last', () => {
  const { sdk, view } = bothOrders([
    { uuid: 'late', _pos: 500, timestamp: at('00:09') },
    { uuid: 'old', timestamp: at('00:01') },
    { uuid: 'mid', _pos: 100, timestamp: at('00:04') },
  ])
  expect(sdk).toEqual(['old', 'mid', 'late'])
  expect(view).toEqual(sdk)
})

it('a parent goes before its child even when the child is older', () => {
  const { sdk, view } = bothOrders([
    { uuid: 'child', parentUuid: 'parent', timestamp: at('00:01') },
    { uuid: 'parent', timestamp: at('00:03') },
    { uuid: 'after', timestamp: at('00:05') },
  ])
  expect(sdk).toEqual(['parent', 'child', 'after'])
  expect(view).toEqual(sdk)
})
