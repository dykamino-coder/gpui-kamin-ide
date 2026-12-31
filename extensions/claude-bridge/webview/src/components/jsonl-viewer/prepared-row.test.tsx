// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { ChatRowCache, prepareChatWindow } from './prepare-chat-window'
import { isSettledProse, prepareJsonlRow, PreparedJsonlRow } from './JsonlEntry'

it('reuses an unchanged mounted row and draws a fresh tree after unmount', () => {
  const root = document.createElement('div')
  const prepare = (text: string) => prepareJsonlRow({
    entry: { type: 'user', uuid: 'row', message: { role: 'user', content: text } },
  })!
  const draw = vi.fn(prepare('first text'))
  const show = () => act(() => render(<div><PreparedJsonlRow draw={draw} /></div>, root))
  show()
  show()
  expect(draw).toHaveBeenCalledTimes(1)
  expect(root.textContent).toContain('first text')
  act(() => render(null, root))
  show()
  expect(draw).toHaveBeenCalledTimes(2)
  expect(draw.mock.results[1].value).not.toBe(draw.mock.results[0].value)
  act(() => render(<div><PreparedJsonlRow draw={prepare('updated text')} /></div>, root))
  expect(root.textContent).toContain('updated text')
  act(() => render(null, root))
})

it('only reuses settled text without tool or delivery state across result revisions', () => {
  const row = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] } } as const
  const prose = { ...row, message: { ...row.message, content: [...row.message.content] } }
  expect(isSettledProse(prose)).toBe(true)
  expect(isSettledProse({ type: 'user', message: { role: 'user', content: 'prompt' } })).toBe(true)
  for (const flag of [true, false]) expect(isSettledProse({ ...prose, __streaming: flag })).toBe(false)
  expect(isSettledProse({ ...prose, submissionId: 'pending' })).toBe(false)
  expect(isSettledProse({ ...prose, message: { role: 'assistant',
    content: [...row.message.content, { type: 'tool_use', id: 'call', name: 'Read', input: {} }] } })).toBe(false)
  expect(isSettledProse({ type: 'user', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'call', content: 'ok' }] } })).toBe(false)
})

it('keeps a live caption for the same prose part and releases it on revision, replacement or activation', () => {
  const cache = new ChatRowCache()
  const uuid = 'a:part-0'
  const part: JsonlEntryData = { type: 'assistant', uuid, __streaming: true,
    message: { role: 'assistant', content: [{ type: 'text', text: 'first' }] } }
  const draw = (row: JsonlEntryData, revision = '1') => {
    prepareChatWindow(cache, [row], { limit: 1 }, revision, undefined, true)
    return cache.get(uuid)?.draw
  }
  const first = draw(part)
  expect(first).toBeTypeOf('function')
  expect(draw(part)).toBe(first)
  const revised = draw(part, '2')
  expect(revised).not.toBe(first)
  expect(draw({ ...part }, '2')).not.toBe(revised)
  expect(draw({ ...part, __streamingActiveBlock: 0 })).toBeUndefined()
})
