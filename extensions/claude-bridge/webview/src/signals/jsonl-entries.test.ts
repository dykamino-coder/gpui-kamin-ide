import { effect } from '@preact/signals'
import { afterEach, expect, it } from 'vitest'
import type { JsonlEntryData } from '../types/jsonl'
import { appendJsonlEntries, clearJsonlEntries, forgetJsonlTab, getJsonlEntries, jsonlEntriesByTab } from './jsonl'

const row = (uuid: string): JsonlEntryData => ({ type: 'user', uuid, message: { role: 'user', content: uuid } })
const shown = (tab: string) => getJsonlEntries(tab).map((entry) => entry.uuid)

afterEach(() => {
  forgetJsonlTab('here')
  forgetJsonlTab('there')
})

it('tells the reader of a chat about its own rows only', () => {
  const seen: unknown[] = []
  const stop = effect(() => { seen.push(shown('here')) })
  appendJsonlEntries('there', [row('t1')])
  appendJsonlEntries('here', [row('h1')])
  appendJsonlEntries('there', [row('t2')])
  clearJsonlEntries('there')
  appendJsonlEntries('here', [row('h2')])
  clearJsonlEntries('here')
  stop()
  expect(seen).toEqual([[], ['h1'], ['h1', 'h2'], []])
})

it('tells the reader about a new array of rows with the same structure, as streamed text gives', () => {
  appendJsonlEntries('here', [row('h1')])
  let reads = 0
  const stop = effect(() => { getJsonlEntries('here'); reads++ })
  jsonlEntriesByTab.value = new Map(jsonlEntriesByTab.peek()).set('here', [row('h1')])
  jsonlEntriesByTab.value = new Map(jsonlEntriesByTab.peek())
  stop()
  expect(reads).toBe(2)
})

it('keeps telling a reader that outlived the closed chat', () => {
  const seen: unknown[] = []
  const stop = effect(() => { seen.push(shown('here')) })
  forgetJsonlTab('here')
  appendJsonlEntries('here', [row('h1')])
  stop()
  expect(seen.at(-1)).toEqual(['h1'])
})
