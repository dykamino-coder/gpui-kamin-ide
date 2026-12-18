// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { JsonlEntryData } from '../../types/jsonl'
import { AssistantEntry } from './AssistantEntry'
import { displayRows } from './display-rows'
import type { RenderModel } from './derived-cache'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))
const prompt: JsonlEntryData = { type: 'user', message: { role: 'user', content: 'Question' } }
const answer = (id: string, engine: string): JsonlEntryData => ({
  type: 'assistant', uuid: id, engine, timestamp: '2026-12-18T00:00:00Z',
  message: { role: 'assistant', content: [{ type: 'text', text: id }] },
})
const model = (rows: JsonlEntryData[]): RenderModel => ({
  merged: rows, visibleMerged: rows, ver: 'v', systemLineCount: 0, toolResults: undefined,
})
const boundary = { turnStartAt: () => undefined }

it('marks the assistant caption for compact placement beside and below prose', () => {
  act(() => render(<AssistantEntry entry={answer('first', 'claude')} />, root))
  expect(root.querySelector('.assistant-message .assistant-caption')).not.toBeNull()
  expect(root.querySelector('.assistant-author-icon')).not.toBeNull()
  expect(root.querySelector('.assistant-caption [title]')?.getAttribute('title')).toBeTruthy()
})

it.each(['claude', 'codex', 'antigravity'])('keeps one %s icon per turn across prepends and streaming replacement', engine => {
  const first = answer('first', engine)
  const next = { ...answer('next', engine), __streaming: true }
  const rows = [prompt, first, next]
  const m = model(rows)
  const projected = displayRows(m, rows, undefined, true, true, boundary)
  act(() => render(<>{projected.rows.filter(r => r.type === 'assistant').map(r => <AssistantEntry key={r.uuid} entry={r} />)}</>, root))
  expect(root.querySelectorAll('[data-engine-icon]')).toHaveLength(1)
  rows[2] = { ...next, message: { role: 'assistant', content: 'More text' } }
  const delta = displayRows(m, rows, undefined, true, true, boundary, projected)
  act(() => render(<AssistantEntry entry={delta.rows.at(-1)!} />, root))
  expect(root.querySelectorAll('[data-engine-icon]')).toHaveLength(0)
  // The same mounted row learns about earlier history without a new prop.
  act(() => { displayRows(model([prompt, first, rows[2]!]), rows, undefined, true, false, boundary) })
  expect(root.querySelectorAll('[data-engine-icon]')).toHaveLength(0)
  const newTurn = [prompt, rows[2]!]
  act(() => { displayRows(model(newTurn), newTurn, undefined, true, false, boundary) })
  expect(root.querySelectorAll('[data-engine-icon]')).toHaveLength(1)
})
