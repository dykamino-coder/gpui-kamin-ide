// @vitest-environment jsdom
// INC-2026-0177: after a trip up through the history and back to the end, the
// store let the old records go, but an effect of the chat kept them: its closure
// shared the scope of a render that had drawn the whole list.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridgeMock = vi.hoisted(() => ({
  setLayout: vi.fn(),
  onJsonlStatus: vi.fn(() => () => {}),
  onOlderPage: vi.fn(() => () => {}),
  requestJsonlReplay: vi.fn(),
  loadOlderPage: vi.fn(),
  reportBoundTab: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { JsonlViewer } from './JsonlViewer'
import { appendJsonlEntries, forgetJsonlTab, jsonlEntriesByTab, prependJsonlEntries } from '../../signals/jsonl'
import { activeTabId, tabs } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import type { JsonlEntryData } from '../../types/jsonl'

const TAB = 'tab-release'
const root = document.createElement('div')
setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc') as () => void

/** Turns of a prompt, a tool call with its result, and an answer. */
const history = (from: number, turns: number) => Array.from({ length: turns }, (_, t) => {
  const at = (i: number) => ({ uuid: `row-${from + t}-${i}`, _pos: (from + t) * 10 + i, timestamp: new Date(1.8e12 + (from + t) * 10_000 + i).toISOString() })
  const id = `call-${from + t}`
  return [
    { ...at(0), type: 'user', message: { role: 'user', content: `request ${from + t}` } },
    { ...at(1), type: 'assistant', message: { role: 'assistant', id: `a-${id}`, content: [{ type: 'tool_use', id, name: 'Read', input: {} }] } },
    { ...at(2), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'text' }] } },
    { ...at(3), type: 'assistant', message: { role: 'assistant', id: `b-${id}`, content: [{ type: 'text', text: `answer ${from + t}` }] } },
  ]
}).flat() as unknown as JsonlEntryData[]
const held = () => jsonlEntriesByTab.peek().get(TAB) ?? []

afterEach(() => {
  act(() => render(null, root))
  forgetJsonlTab(TAB)
  activeTabId.value = null
  vi.useRealTimers()
})

it('releases the history the reader scrolled through once the chat rests at its end', async () => {
  vi.useFakeTimers()
  tabs.value = [{ id: TAB, label: 'Chat', status: 'connected' } as never]
  activeTabId.value = TAB
  chatAtBottom.value = true
  appendJsonlEntries(TAB, history(500, 60))
  act(() => render(<JsonlViewer />, root))
  // Two trips: the second must not leave more behind than the first.
  for (let trip = 0; trip < 2; trip++) {
    act(() => { chatAtBottom.value = false })
    act(() => { prependJsonlEntries(TAB, history(100, 400)) })
    expect(held().length).toBeGreaterThan(1600)
    act(() => { chatAtBottom.value = true })
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(held().length).toBeLessThan(300)
  }
  const watch = () => {
    act(() => { chatAtBottom.value = false })
    act(() => { prependJsonlEntries(TAB, history(100, 400)) })
    const rows = held().slice(0, 1000).map((row) => new WeakRef(row))
    act(() => { chatAtBottom.value = true })
    act(() => { vi.advanceTimersByTime(10_000) })
    return rows
  }
  const rows = watch()
  vi.useRealTimers()
  for (let i = 0; i < 5; i++) {
    await new Promise((done) => setTimeout(done, 20))
    gc()
  }
  expect(rows.filter((row) => row.deref()).length).toBe(0)
  expect(root.textContent).toContain('answer 559')
})
