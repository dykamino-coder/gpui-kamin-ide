// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridge = vi.hoisted(() => ({
  onJsonlStatus: vi.fn(() => () => {}),
  onOlderPage: vi.fn(() => () => {}),
  requestJsonlReplay: vi.fn(),
  requestOlderPage: vi.fn(),
  reportBoundTab: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { boundTabId } from '../../signals/session-binding'
import { activeTabId, tabs } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { markdownReady } from '../../utils/render-markdown'
import { markdownOf } from './first-rows'
import { JsonlViewer } from './JsonlViewer'

const TAB = 'first-rows'
const root = document.createElement('div')
const row = (n: number, text: string, role = n % 2 ? 'user' : 'assistant'): JsonlEntryData => ({
  type: role, uuid: `${TAB}-${text}`, _ord: n, timestamp: new Date(1_790_000_000_000 + n * 1000).toISOString(),
  message: { id: text, role, content: role === 'user' ? text : [{ type: 'text', text }] },
}) as JsonlEntryData
const chat = (name: string, turns: number) => Array.from({ length: turns * 2 }, (_, i) => row(i + 1, `${name} ${i + 1} **bold**`))
const nextTask = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

beforeEach(() => {
  tabs.value = [{ id: TAB, status: 'connected' } as never]
  activeTabId.value = TAB
  boundTabId.value = null
  act(() => render(<JsonlViewer />, root))
})
afterEach(() => {
  act(() => render(null, root))
  forgetJsonlTab(TAB)
})

it('keeps the cover until the Markdown of the first rows is made, then draws them all at once', async () => {
  expect(root.textContent).toContain('Loading conversation')
  const rows = chat('cold', 3)
  const seen = new Set<number>()
  const watch = new MutationObserver(() => seen.add(root.querySelectorAll('[data-row-key]').length))
  watch.observe(root, { childList: true, subtree: true })
  act(() => { appendJsonlEntries(TAB, rows) })
  expect(root.textContent).toContain('Loading conversation')
  expect(root.querySelectorAll('[data-row-key]')).toHaveLength(0)
  // A message typed now would go to a chat nobody sees yet.
  expect(boundTabId.value).toBeNull()
  await vi.waitFor(async () => { await nextTask(); expect(root.querySelectorAll('[data-row-key]')).toHaveLength(6) })
  watch.disconnect()
  expect([...seen].filter(Boolean)).toEqual([6])
  expect(root.textContent).not.toContain('Loading conversation')
  expect(boundTabId.value).toBe(TAB)
})

it('draws at once when there is nothing to divide', () => {
  act(() => { appendJsonlEntries(TAB, chat('single', 1)) })
  expect(root.querySelectorAll('[data-row-key]')).toHaveLength(2)
})

it('never covers rows that are on the screen', async () => {
  act(() => { appendJsonlEntries(TAB, chat('single', 1)) })
  act(() => { appendJsonlEntries(TAB, chat('later', 4).map((r) => ({ ...r, _ord: r._ord! + 10 }))) })
  expect(root.querySelectorAll('[data-row-key]')).toHaveLength(10)
})

it('prepares only the texts the window draws', () => {
  const rows = [...chat('early', 2), row(5, 'typed'), { ...row(6, 'written'), __streaming: true } as JsonlEntryData, row(8, 'last')]
  expect(markdownOf(TAB, rows, 3)).toEqual(['last'])
  expect(markdownOf(TAB, rows, 2, 4)).toEqual(['early 4 **bold**'])
  expect(markdownReady('last', { workspaceLinks: true })).toBe(false)
})
