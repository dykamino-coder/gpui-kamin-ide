// @vitest-environment jsdom
// Live 1.0.167 (F27): the collapsed "1 tool call · Read ×1" row of a failed
// call looked like a success; only the expanded card said it failed.
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { ToolUseGroup } from './ToolUseGroup'
import { ToolGroupEntry } from './ToolGroupEntry'
import type { JsonlEntryData } from '../../types/jsonl'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))

const failed = new Map([
  ['a', { content: 'Error: no such file', isError: true }],
  ['b', { content: 'ok', isError: false }],
])

it('a collapsed group of tools in one message says how many failed', () => {
  const blocks = [
    { type: 'tool_use', id: 'a', name: 'Read', input: {} },
    { type: 'tool_use', id: 'b', name: 'Read', input: {} },
  ]
  act(() => render(<ToolUseGroup blocks={blocks as never} toolResults={failed} />, root))
  expect(root.querySelector('.tool-group-failed')?.textContent).toContain('1 failed')
})

it('a collapsed run of tool-only entries says how many failed', () => {
  const entry = {
    type: 'tool_group',
    _groupEntries: [
      { type: 'assistant', uuid: 'x1', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: {} }] } },
      { type: 'user', uuid: 'x2', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'Error' }] } },
    ],
  } as unknown as JsonlEntryData
  act(() => render(<ToolGroupEntry entry={entry} toolResults={failed} />, root))
  expect(root.querySelector('.tool-group-failed')?.textContent).toContain('1 failed')
})

it('a group without failures shows no failure mark', () => {
  const blocks = [{ type: 'tool_use', id: 'b', name: 'Read', input: {} }, { type: 'tool_use', id: 'b2', name: 'Read', input: {} }]
  act(() => render(<ToolUseGroup blocks={blocks as never} toolResults={failed} />, root))
  expect(root.querySelector('.tool-group-failed')).toBeNull()
})
