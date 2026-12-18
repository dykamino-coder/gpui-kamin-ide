// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { resetTurnStepsState, setTurnStepsMode } from '../../signals/turn-steps'
import { getRenderModel } from './derived-cache'
import { displayRows } from './display-rows'
import { JsonlEntry } from './JsonlEntry'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  resetTurnStepsState()
})

it.each(['claude', 'codex', 'antigravity'])('%s preserves thinking and complete prose through streaming and replay', (engine) => {
  setTurnStepsMode('folded')
  const content: ContentBlock[] = [
    { type: 'thinking', thinking: 'Inspect then verify.' },
    ...['OPENING', 'PROJECT', 'SERVER'].map((label) => ({
      type: 'text' as const,
      text: Array.from({ length: 80 }, (_, i) => `${label} line ${i}`).join('\n'),
    })),
  ]
  const prompt: JsonlEntryData = { type: 'user', uuid: 'p', timestamp: '2026-12-16T00:00:00Z', message: { role: 'user', content: 'Explain' } }
  const canonical = content.map((block, i): JsonlEntryData => ({
    type: 'assistant', engine, uuid: `a${i}`, parentUuid: i ? `a${i - 1}` : 'p',
    timestamp: '2026-12-16T00:00:02Z',
    message: { id: 'reply', role: 'assistant', content: [block] },
  }))
  const snapshots = [true, false].map((__streaming): JsonlEntryData[] => [prompt, {
    ...canonical[0]!, uuid: 'stream', __streaming, message: { id: 'reply', role: 'assistant', content },
  }])
  snapshots.push([prompt, ...canonical])
  const original = JSON.stringify(snapshots)
  for (const [index, entries] of snapshots.entries()) {
    const model = getRenderModel(`replay-${engine}-${index}`, entries, [], 0, 1)
    const shown = displayRows(model, entries, undefined, true, index === 0, {
      known: (uuid: string) => entries.some((entry) => entry.uuid === uuid),
      turnStartAt: () => undefined,
    })
    act(() => render(<>{shown.rows.map((entry) => <JsonlEntry key={entry.uuid} entry={entry} />)}</>, root))
    if (index === 0) {
      expect(root.querySelectorAll('[role="status"]')).toHaveLength(1)
      expect(root.querySelectorAll('.jsonl-entry-assistant .block-thinking')).toHaveLength(0)
      expect(root.querySelectorAll('.jsonl-entry-assistant > .block-text')).toHaveLength(3)
      continue
    }
    expect(root.querySelectorAll('.jsonl-entry-assistant .block-thinking .fa-brain')).toHaveLength(index === 2 ? 0 : 1)
    const prose = root.querySelectorAll('.jsonl-entry-assistant > .block-text')
    expect(prose).toHaveLength(3)
    for (const [i, block] of [...prose].entries()) {
      expect(block.textContent).toContain(['OPENING', 'PROJECT', 'SERVER'][i] + ' line 79')
    }
    if (index === 2) {
      expect(root.querySelector('.turn-steps-summary')?.textContent).toContain('1 step · worked 2 s')
      expect(root.querySelector('.turn-steps-summary')?.tagName).toBe('BUTTON')
      expect(root.querySelector('.block-thinking')).toBeNull()
      act(() => setTurnStepsMode('expanded'))
      expect(root.querySelector('.turn-steps-body')).not.toBeNull()
      expect(root.querySelectorAll('.block-thinking')).toHaveLength(1)
      expect(root.querySelector<HTMLDetailsElement>('.thinking-fold')?.open).toBe(true)
      expect(root.querySelector('.block-thinking')?.textContent).toContain('Inspect then verify.')
    }
  }
  expect(JSON.stringify(snapshots)).toBe(original)
})
