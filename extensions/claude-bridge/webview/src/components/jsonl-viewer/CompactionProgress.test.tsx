// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { forgetCompaction, noteCompactionRows, noteCompactionStream } from '../../signals/compaction'
import { CompactionProgress } from './CompactionProgress'
import { SystemEntry } from './SystemEntry'

const marker = (streaming: boolean, tokens?: number) => ({ type: 'assistant', __compaction: true, __streaming: streaming, __compactionTokens: tokens }) as unknown as JsonlEntryData
const boundary = (compactMetadata: object) => ({ type: 'system', subtype: 'compact_boundary', compactMetadata }) as unknown as JsonlEntryData
let root: HTMLElement
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  root = document.createElement('div')
})
afterEach(() => {
  act(() => { forgetCompaction('t'); render(null, root) })
  vi.useRealTimers()
})

it('stands in the chat while the compaction runs, counts its time, and leaves with its result', () => {
  act(() => render(<CompactionProgress tabId="t" />, root))
  expect(root.textContent).toBe('')
  act(() => { noteCompactionStream('t', marker(true)) })
  const status = root.querySelector('[role="status"]')!
  expect(status.textContent).toContain('Compacting conversation…')
  act(() => { vi.advanceTimersByTime(65_000) })
  expect(root.textContent).toContain('1 min 05 s')
  // A later snapshot of the same compaction does not restart the clock.
  act(() => { noteCompactionStream('t', marker(true)) })
  expect(root.textContent).toContain('1 min 05 s')
  expect(root.textContent).not.toContain('tokens')
  act(() => { noteCompactionStream('t', marker(true, 1_100)) })
  expect(root.textContent).toContain('1 min 05 s · 1.1K tokens')
  // The CLI's own report of the same compaction has no count.
  act(() => { noteCompactionStream('t', marker(true)) })
  expect(root.textContent).toContain('1.1K tokens')
  act(() => { noteCompactionRows('t', [boundary({})]) })
  expect(root.textContent).toBe('')
})

it('says how the finished compaction went', () => {
  act(() => render(<SystemEntry entry={boundary({ trigger: 'auto', preTokens: 430_582, postTokens: 58_813, durationMs: 58_148 })} />, root))
  expect(root.textContent).toContain('Conversation compacted')
  expect(root.textContent).toContain('automatic')
  expect(root.textContent).toContain('430,582 → 58,813 tokens')
  expect(root.textContent).toContain('−86%')
  expect(root.textContent).toContain('58 s')
})