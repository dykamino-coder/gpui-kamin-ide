// @vitest-environment jsdom
// A call's result arrives after the row that shows the call: every row built
// from results has to show it at once, without a click or a remount.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { storage } from '@bridge/storage'

const bridgeMock = vi.hoisted(() => ({
  setLayout: vi.fn(),
  onJsonlStatus: vi.fn(() => () => {}),
  onOlderPage: vi.fn(() => () => {}),
  requestJsonlReplay: vi.fn(),
  requestOlderPage: vi.fn(),
  reportBoundTab: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { JsonlViewer } from './JsonlViewer'
import { ownResults } from './row-results'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabActivity } from '../../signals/ui'
import { appendJsonlEntries, clearJsonlEntries } from '../../signals/jsonl'
import { resetTurnStepsState, setTurnStepsMode } from '../../signals/turn-steps'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'

const TAB = 'tab-late'
const root = document.createElement('div')
let order = 0
let engine: string | undefined

const row = (type: 'user' | 'assistant', content: string | ContentBlock[]): JsonlEntryData => {
  const n = ++order
  return {
    type, uuid: `row-${n}`, _ord: n, engine, timestamp: new Date(Date.UTC(2026, 11, 24, 3, 0, n)).toISOString(),
    message: { role: type, ...(type === 'assistant' ? { id: `msg-${n}` } : {}), content },
  } as JsonlEntryData
}
const call = (id: string, name: string, input: unknown = {}): ContentBlock => ({ type: 'tool_use', id, name, input }) as ContentBlock
const result = (id: string, content: string, is_error = false) =>
  row('user', [{ type: 'tool_result', tool_use_id: id, content, is_error } as ContentBlock])
const add = (...rows: JsonlEntryData[]) => act(() => { appendJsonlEntries(TAB, rows) })
const working = (on: boolean) => act(() => { tabActivity.value = new Map([[TAB, { rawTitle: '', isWorking: on }]]) })

beforeEach(() => {
  storage.clear()
  order = 0
  engine = undefined
  resetTurnStepsState()
  clearJsonlEntries(TAB)
  tabs.value = [{ id: TAB, label: 'Chat', status: 'connected' } as never]
  activeTabId.value = TAB
})
afterEach(() => {
  act(() => render(null, root))
  tabActivity.value = new Map()
  resetTurnStepsState()
})

const question = { questions: [{ question: 'Which color do you want?', options: [{ label: 'Red' }, { label: 'Green' }] }] }

it.each([
  [undefined, 'mcp__user-tools__AskUserQuestion'],
  ['codex', 'mcp__bridge_interactive__AskUserQuestion'],
  ['antigravity', 'mcp__user-tools__AskUserQuestion'],
])('shows the answer in the question row when it arrives (engine %s)', (name, tool) => {
  engine = name
  add(row('user', 'ask me'), row('assistant', [call('q', tool, question)]))
  working(true)
  act(() => render(<JsonlViewer />, root))
  expect(root.textContent).toContain('Which color do you want?')
  expect(root.textContent).not.toContain('Green')
  add(result('q', 'The user answered: Green'))
  expect(root.textContent).toContain('Green')
  add(row('assistant', [{ type: 'text', text: 'DONE' }]))
  working(false)
  expect(root.textContent).toContain('Green')
})

it.each([undefined, 'codex', 'antigravity'])('shows a result in the opened steps when it arrives (engine %s)', name => {
  engine = name
  setTurnStepsMode('expanded')
  add(row('user', 'go'), row('assistant', [{ type: 'text', text: 'Reading.' }, call('r', 'Read', { file_path: 'a.txt' })]))
  working(true)
  act(() => render(<JsonlViewer />, root))
  expect(root.textContent).toContain('a.txt')
  expect(root.textContent).not.toContain('Result')
  add(result('r', 'contents of the file'))
  expect(root.textContent).toContain('Result 20 chars')
})

it('counts a failed call of a group when its result arrives', () => {
  setTurnStepsMode('expanded')
  add(row('user', 'go'), row('assistant', [call('a', 'Read')]), row('assistant', [call('b', 'Read')]))
  working(true)
  act(() => render(<JsonlViewer />, root))
  add(result('a', 'fine'))
  expect(root.querySelector('.tool-group-failed')).toBeNull()
  add(result('b', 'no such file', true))
  expect(root.querySelector('.tool-group-failed')?.textContent).toContain('1 failed')
  expect(root.textContent).toContain('Result 12 chars')
})

it('gives a row a new map only when one of its own results changes', () => {
  const entry = row('assistant', [call('a', 'Read'), call('b', 'Read')])
  const shared = new Map([['a', { content: 'one', isError: false }]])
  const first = ownResults(entry, shared)
  shared.set('other', { content: 'x', isError: false })
  expect(ownResults(entry, shared, first)).toBe(first)
  shared.set('b', { content: 'two', isError: false })
  const second = ownResults(entry, shared, first)
  expect([...second.keys()]).toEqual(['a', 'b'])
  shared.set('b', { content: 'two', isError: true })
  expect(ownResults(entry, shared, second)).not.toBe(second)
  shared.delete('a')
  expect([...ownResults(entry, shared, second).keys()]).toEqual(['b'])
})
