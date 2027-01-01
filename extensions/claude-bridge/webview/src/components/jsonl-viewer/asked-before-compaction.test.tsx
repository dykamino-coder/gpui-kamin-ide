// @vitest-environment jsdom
// A side question or `/cost` has no row in any transcript. A compaction puts a
// new part of the chat below it, and the question stays where it was asked.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { storage } from '@bridge/storage'

import './host-history.test-support'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, clearJsonlEntries } from '../../signals/jsonl'
import { forgetSubmissions, receiveSubmission } from '../../signals/submissions'
import type { JsonlEntryData } from '../../types/jsonl'

const TAB = 'tab-compacted'
const root = document.createElement('div')
const time = (n: number) => Date.UTC(2026, 11, 24, 3, 0, n)
const say = (n: number, type: 'user' | 'assistant', text: string) =>
  ({
    type,
    uuid: `row-${n}`,
    _ord: n,
    timestamp: new Date(time(n)).toISOString(),
    message: { role: type, ...(type === 'assistant' ? { id: `msg-${n}` } : {}), content: text },
  }) as JsonlEntryData
const add = (...rows: JsonlEntryData[]) => act(() => void appendJsonlEntries(TAB, rows))
const ask = (id: string, at: number, text: string) =>
  act(() =>
    receiveSubmission(TAB, { id, text, state: 'read', committed: true, createdAt: time(at), localResponse: `${text} is 42` }),
  )
const order = (...texts: string[]) => {
  const at = texts.map((text) => root.textContent!.indexOf(text))
  expect(at.every((place) => place >= 0)).toBe(true)
  return [...texts].sort((a, b) => root.textContent!.indexOf(a) - root.textContent!.indexOf(b))
}

beforeEach(() => {
  storage.clear()
  clearJsonlEntries(TAB)
  tabs.value = [{ id: TAB, label: 'Chat', status: 'connected' } as never]
  activeTabId.value = TAB
})
afterEach(() => {
  act(() => render(null, root))
  forgetSubmissions(TAB)
})

it('keeps what was asked before a compaction at its place, and what is asked after it below', () => {
  add(say(1, 'user', 'first prompt'), say(2, 'assistant', 'first answer'))
  ask('side', 3, '/btw early')
  add(say(4, 'user', 'second prompt'), say(5, 'assistant', 'second answer'))
  act(() => render(<JsonlViewer />, root))
  const before = ['first answer', '/btw early', '/btw early is 42', 'second prompt', 'second answer']
  expect(order(...before)).toEqual(before)

  add(
    { type: 'system', subtype: 'compact_boundary', uuid: 'cut', _ord: 6, timestamp: new Date(time(6)).toISOString(), content: 'Conversation compacted' } as JsonlEntryData,
    say(7, 'user', 'third prompt'),
    say(8, 'assistant', 'third answer'),
  )
  ask('later', 9, '/btw late')
  const after = [...before, 'third prompt', 'third answer', '/btw late']
  expect(order(...after)).toEqual(after)
  expect(root.textContent!.split('/btw early is 42')).toHaveLength(2)
})
