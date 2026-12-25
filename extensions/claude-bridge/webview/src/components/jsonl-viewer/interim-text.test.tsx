// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { resetTurnStepsState, setTurnStepsMode } from '../../signals/turn-steps'
import { foldAssistantEntries } from '../../signals/merge-assistant'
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
function show(entries: JsonlEntryData[], working = false) {
  const grouped = groupChatSegment(entries)
  const rows = foldTurnSteps(separateThinkingRows(grouped), { working }).rows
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

describe('Claude progress between tool calls', () => {
  const thought = (id: string, display: string, thinking: string, narration?: true) =>
    ({ ...row(id + (narration ? '-note' : '-thought'), [{ type: 'thinking', thinking, narration }], id), thinkingDisplay: display })
  const progress = (id: string, display: string, note: string) => [thought(id, display, note, true), row(id + '-tool', [tool(id)], id)]
  it.each([true, false])('shows successive notes once with collapsed tools (store joined: %s)', joined => {
    const entries = [prompt, ...progress('first', 'summarized', 'The build passed.'),
      ...progress('next', 'updates', 'Checking the client.'), ...progress('last', 'summarized', 'Found a missing handler.'),
      row('reply', [text('Fixed.')])]
    const stored = joined ? foldAssistantEntries(entries) : entries
    const original = JSON.stringify(stored)
    show(stored, true)
    const expected = ['The build passed.', 'Checking the client.', 'Found a missing handler.', 'Fixed.']
    expect(prose()).toEqual(expected)
    expect(root.querySelectorAll('.assistant-progress')).toHaveLength(2)
    expect(root.querySelector('.thinking-fold')).toBeNull()
    expand()
    expect(prose()).toEqual(expected)
    expect(JSON.stringify(stored)).toBe(original)
    show(stored)
    expect(prose()).toEqual(expected)
  })
  it.each([true, false])('keeps the reasoning before a note, and reasoning alone, inside steps (store joined: %s)', joined => {
    const entries = [prompt, thought('both', 'summarized', 'Weighing two ways'), ...progress('both', 'summarized', 'Taking the first way.'),
      thought('alone', 'summarized', 'Only thinking'), row('alone-tool', [tool('alone')], 'alone'), row('answer', [text('Done.')])]
    show(joined ? foldAssistantEntries(entries) : entries)
    expect(prose()).toEqual(['Taking the first way.', 'Done.'])
    expect(root.querySelectorAll('.assistant-progress')).toHaveLength(1)
    expand()
    expect([...root.querySelectorAll('.thinking-fold')].map(fold => fold.textContent)).toEqual([
      expect.stringContaining('Weighing two ways'), expect.stringContaining('Only thinking')])
  })
  it('shows a note whose tool call is on a different page, and one next to prose', () => {
    const [note] = progress('split', 'summarized', 'Checking the remaining changes.')
    show([prompt, note!])
    expect(prose()).toEqual(['Checking the remaining changes.'])
    show([prompt, note!, row('answer', [text('Done.')], 'split')])
    expect(prose()).toEqual(['Checking the remaining changes.', 'Done.'])
  })
  it('keeps an empty note and the notes of an unknown engine out of the prose', () => {
    show([prompt, ...progress('empty', 'summarized', '  '),
      ...progress('unknown', 'summarized', 'Another engine').map(entry => ({ ...entry, engine: 'unknown' })), row('answer', [text('Answer')])])
    expect(prose()).toEqual(['Answer'])
    expect(root.querySelector('.assistant-progress')).toBeNull()
  })
})
