// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { displayRows } from './display-rows'
import { JsonlEntry } from './JsonlEntry'
import { buildToolResultMap } from '../../lib/tool-result-cache'
import type { JsonlEntryData } from '../../types/jsonl'

const prompt: JsonlEntryData = { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'work' } }
const assistant = (uuid: string, content: any[], streaming?: boolean): JsonlEntryData => ({
  type: 'assistant', uuid, __streaming: streaming, message: { role: 'assistant', content },
})
const box = document.createElement('div')
afterEach(() => { act(() => render(null, box)); box.remove() })

it.each(['claude', 'codex', 'antigravity'])('keeps one keyed activity through the live %s turn', engine => {
  document.body.append(box)
  const thoughts = assistant('thought', [{ type: 'thinking', thinking: 'one' }], true)
  const args = assistant('stream', [{ type: 'tool_use', id: 'call', name: 'Edit', input: {} }], true)
  const call = assistant('sent', [{ type: 'tool_use', id: 'call', name: 'Edit', input: { file_path: 'a.ts' } }])
  const result: JsonlEntryData = { type: 'user', uuid: 'result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: 'ok' }] } }
  const states = [[thoughts], [thoughts, assistant('t2', [{ type: 'thinking', thinking: 'two' }])],
    [thoughts, args], [thoughts, call], [thoughts, call, result],
    [thoughts, call, result, assistant('t3', [{ type: 'thinking', thinking: 'next' }], true)]]
  let status: Element | null = null
  for (const tail of states) {
    const rows = [prompt, ...tail.map(row => ({ ...row, engine } as JsonlEntryData))]
    const toolResults = buildToolResultMap(rows)
    const view = displayRows({ visibleMerged: rows, merged: rows, ver: String(tail.length), toolResults, systemLineCount: 0 }, rows, undefined, true, true, { turnStartAt: () => undefined })
    act(() => render(<>{view.rows.map(entry => <JsonlEntry key={entry.uuid} entry={entry} toolResults={toolResults} />)}</>, box))
    const indicators = box.querySelectorAll('[role="status"]')
    expect(indicators).toHaveLength(1)
    expect(box.querySelectorAll('.fa-spin')).toHaveLength(1)
    const current = indicators[0]!
    if (status) expect(current).toBe(status)
    status = current
    expect((current.parentElement as HTMLElement).style.height).toBe('56px')
  }
  const note = assistant('note', [{ type: 'thinking', thinking: 'hidden activity' }, { type: 'text', text: 'Intermediate explanation' }], true)
  const rows = [prompt, thoughts, note, call, result, args]
  const toolResults = buildToolResultMap(rows)
  const view = displayRows({ visibleMerged: rows, merged: rows, ver: 'note', toolResults, systemLineCount: 0 }, rows, undefined, true, true, { turnStartAt: () => undefined })
  act(() => render(<>{view.rows.map(entry => <JsonlEntry key={entry.uuid} entry={entry} toolResults={toolResults} />)}</>, box))
  expect(box.querySelector('.block-text')?.textContent).toContain('Intermediate explanation')
  expect(box.querySelectorAll('[role="status"]')).toHaveLength(1)
  expect(box.querySelectorAll('.fa-spin')).toHaveLength(1)
  expect(box.querySelector('[role="status"]')).toBe(status)
})
