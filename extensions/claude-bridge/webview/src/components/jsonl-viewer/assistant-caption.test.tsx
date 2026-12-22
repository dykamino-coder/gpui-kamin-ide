// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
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
  // The meta line opens the message: time, then copy/save.
  const message = root.querySelector('.assistant-message')!
  expect(message.firstElementChild!.classList.contains('assistant-caption')).toBe(true)
  expect(message.querySelector('.assistant-caption .entry-role + .msg-actions')).not.toBeNull()
})

it('gives every assistant message the icon of the engine that wrote it, across a switch and streaming', () => {
  const rows = [prompt, answer('first', 'claude'), answer('second', 'claude'), answer('third', 'codex'),
    { ...answer('fourth', 'codex'), __streaming: true }]
  const projected = displayRows(model(rows), rows, undefined, true, true, boundary)
  act(() => render(<>{projected.rows.filter(r => r.type === 'assistant').map(r => <AssistantEntry key={r.uuid} entry={r} />)}</>, root))
  const icons = [...root.querySelectorAll('.assistant-message')].map(m => m.querySelector('.assistant-author-icon [data-engine-icon]')?.getAttribute('data-engine-icon'))
  expect(icons).toEqual(['claude', 'claude', 'codex', 'codex'])
})

it('reserves the icon gutter at every width: no width rule moves or drops it', () => {
  const css = (name: string) => fs.readFileSync(path.join(__dirname, '../../theme', name), 'utf8')
  const caption = css('components/assistant-caption.css')
  expect(caption).not.toMatch(/@media/)
  expect(caption).toMatch(/\.assistant-author-icon \{[^}]*position: absolute;[^}]*left: 0;/)
  expect(css('variables.css')).toMatch(/--chat-gutter: 24px;/)
  const feed = css('components/jsonl.css')
  expect(feed).toMatch(/\.asst-merge-container \{[^}]*padding: 0 var\(--chat-pad-x\) var\(--chat-pad-y\) var\(--chat-gutter\);/)
  expect(feed).toMatch(/\.turn-steps-summary \{[^}]*margin-left: var\(--chat-gutter\);/)
})