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
  const progress = (id: string, display: string, note: string, thinkingDurationMs = 2) => [
    { ...row(id + '-note', [{ type: 'thinking', thinking: note }], id), thinkingDisplay: display, thinkingDurationMs },
    row(id + '-tool', [tool(id)], id),
  ]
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
  it('shows a Claude progress summary even if its tool call is on a different page', () => {
    const [summary] = progress('split', 'summarized', 'Checking the remaining changes.')
    const stopped = { ...summary!, message: { ...summary!.message!, stop_reason: 'tool_use' } }
    const end = { ...summary!, uuid: 'end', message: { ...summary!.message!, id: 'end', stop_reason: 'end_turn' } }
    show([prompt, stopped, end])
    expect(prose()).toEqual(['Checking the remaining changes.'])
    expect(root.querySelectorAll('.assistant-progress')).toHaveLength(1)
    show([prompt, stopped, row('answer', [text('Done.')], 'split')])
    expect(prose()).toEqual(['Done.'])
  })
  it.each([true, false])('keeps the reasoning before a note, and reasoning alone, inside steps (store joined: %s)', joined => {
    const [reasoned] = progress('both', 'summarized', 'Weighing two ways', 4_000)
    const entries = [prompt, { ...reasoned!, uuid: 'both-reasoned' }, ...progress('both', 'summarized', 'Taking the first way.', 700),
      ...progress('alone', 'summarized', 'Only thinking', 800), row('answer', [text('Done.')])]
    show(joined ? foldAssistantEntries(entries) : entries)
    expect(prose()).toEqual(['Taking the first way.', 'Done.'])
    expect(root.querySelectorAll('.assistant-progress')).toHaveLength(1)
    expand()
    expect([...root.querySelectorAll('.thinking-fold')].map(fold => fold.textContent)).toEqual([
      expect.stringContaining('Weighing two ways'), expect.stringContaining('Only thinking')])
  })
  it('keeps unmarked reasoning, empty blocks and reasoning accompanying real prose inside steps', () => {
    const mixed = progress('mixed', 'summarized', 'Reasoning before prose')
    show([prompt, ...progress('plain', '', 'Unmarked'), ...progress('empty', 'summarized', '  '),
      mixed[0]!, row('note', [text('Progress')], 'mixed'), mixed[1]!,
      ...['codex', 'antigravity', 'unknown'].flatMap(engine =>
        progress(engine, 'summarized', 'Another engine').map(entry => ({ ...entry, engine }))),
      { ...row('end', [{ type: 'thinking', thinking: 'Before the answer' }]), thinkingDisplay: 'summarized' },
      row('answer', [text('Answer')])])
    expect(prose()).toEqual(['Progress', 'Answer'])
    expect(root.querySelector('.assistant-progress')).toBeNull()
  })
})
