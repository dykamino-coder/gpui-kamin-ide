// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { resetTurnStepsState, setTurnStepsMode } from '../../signals/turn-steps'
import { groupChatSegment } from './prepare-jsonl-entries'
import { separateThinkingRows } from './thinking-rows'
import { foldTurnSteps } from './turn-steps'
import { JsonlEntry } from './JsonlEntry'

const root = document.createElement('div')
beforeEach(() => setTurnStepsMode('folded'))
afterEach(() => {
  act(() => render(null, root))
  resetTurnStepsState()
})
const text = (value: string): ContentBlock => ({ type: 'text', text: value })
const tool = (id: string): ContentBlock => ({ type: 'tool_use', id, name: 'Read', input: { file_path: `${id}.ts` } })
const row = (uuid: string, content: ContentBlock[], messageId = uuid): JsonlEntryData => ({
  type: 'assistant', uuid, timestamp: '2026-12-17T12:00:01Z',
  message: { role: 'assistant', id: messageId, content },
})
const prompt: JsonlEntryData = { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'Inspect the project' } }
function show(entries: JsonlEntryData[]) {
  const grouped = groupChatSegment(entries)
  const rows = foldTurnSteps(separateThinkingRows(grouped), { working: false }).rows
  act(() => render(<>{rows.map(entry => <JsonlEntry key={entry.uuid} entry={entry} />)}</>, root))
  return rows
}
const prose = () => [...root.querySelectorAll('.jsonl-entry-assistant .block-text')].map(node => node.textContent)
const expand = () => act(() => {
  root.querySelectorAll<HTMLButtonElement>('.turn-steps-summary[aria-expanded="false"]').forEach(button => button.click())
})

describe.each(['claude', 'codex', 'antigravity'])('%s interim assistant text', engine => {
  it('keeps a text record followed by tool records of one API message visible while steps are folded', () => {
    const entries = [prompt, row('thought', [{ type: 'thinking', thinking: 'Detailed reasoning' }]),
      row('narration', [text('Progress before tools')], 'shared-message'),
      row('call-a', [tool('a')], 'shared-message'), row('call-b', [tool('b')], 'shared-message'),
      row('answer', [text('Final answer')])].map(entry => ({ ...entry, engine }))
    show(entries)
    expect(root.textContent).toContain('Progress before tools')
    expect(root.querySelector('.thinking-fold')).toBeNull()
    expect(root.querySelector('.tool-group-body')).toBeNull()
    expand()
    expect(root.querySelector<HTMLDetailsElement>('.thinking-fold')?.open).toBe(true)
    expect(root.textContent).toContain('Detailed reasoning')
    expect(root.querySelector('.tool-group-body')).not.toBeNull()
  })

  it('preserves every text block and its order in a mixed message and a text/tool/text sequence', () => {
    show([prompt, row('mixed', [text('First point'), tool('one'), text('Second point'), tool('two'), text('Third point')]),
      row('separate-call', [tool('three')]), row('separate-note', [text('Fourth point')]),
      row('last-call', [tool('four')]), row('final', [text('Final answer')])])
    expect(prose()).toEqual(['First point', 'Second point', 'Third point', 'Fourth point', 'Final answer'])
    expect(root.querySelectorAll('.turn-steps-summary')).toHaveLength(4)
  })

  it('expands reasoning with its steps, remembers an individual choice across replay and history, and expands all', () => {
    const entries = [prompt, row('mixed', [{ type: 'thinking', thinking: 'Full reasoning' }, text('Visible progress'), tool('a')]),
      row('answer', [text('Final answer')])]
    show(entries)
    expect(root.textContent).toContain('Visible progress')
    expand()
    let thought = root.querySelector<HTMLDetailsElement>('.thinking-fold')!
    expect(thought.open).toBe(true)
    act(() => { thought.open = false; thought.dispatchEvent(new Event('toggle')) })
    show([prompt, entries[1]!, row('continuation', [tool('continued')], 'mixed'), entries[2]!])
    expand()
    expect(root.querySelector<HTMLDetailsElement>('.thinking-fold')?.open).toBe(false)
    show([row('history', [text('Earlier answer')]), ...entries.map(entry => ({ ...entry })), row('new', [text('New answer')])])
    expect(root.querySelector<HTMLDetailsElement>('.thinking-fold')?.open).toBe(false)
    act(() => setTurnStepsMode('folded'))
    expect(root.querySelector('.thinking-fold')).toBeNull()
    act(() => setTurnStepsMode('expanded'))
    thought = root.querySelector<HTMLDetailsElement>('.thinking-fold')!
    expect(thought.open).toBe(true)
    expect(root.textContent).toContain('Full reasoning')
  })
})
