// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { ServiceEntry } from './ServiceEntry'
import { SystemEntry } from './SystemEntry'
import { TeammateEntry } from './TeammateEntry'
import { CompactSummaryEntry } from './CompactSummaryEntry'

it.each([
  [{ type: 'system', subtype: 'engine_switch', content: '→ model' }, SystemEntry],
  [{ type: 'system', subtype: 'hook_summary', hookSummary: [{ event: 'Stop' }] }, SystemEntry],
  [{ type: 'user', message: { content: '<teammate-message teammate_id="helper">Report</teammate-message>' } }, TeammateEntry],
  [{ type: 'user', isCompactSummary: true, message: { content: 'Earlier context' } }, CompactSummaryEntry],
] as const)('retains the specialised service renderer without a duplicate caption: %j', (row, renderer) => {
  const node = ServiceEntry({ entry: { uuid: 'service', ...row } as JsonlEntryData })
  expect(node.props.class).toBe('service-entry')
  expect(node.type).toBe('div')
  expect(node.props.children.type).toBe(renderer)
})

it('shows a record without readable text as one named line and its data on demand', () => {
  const root = document.createElement('div')
  const entry = { type: 'attachment', uuid: 'a1', attachment: { type: 'deferred_tools_delta', names: ['Alpha'] } } as unknown as JsonlEntryData
  act(() => render(<ServiceEntry entry={entry} />, root))
  const toggle = root.querySelector<HTMLButtonElement>('.service-data-toggle')!
  expect(root.textContent).toBe('Deferred tools delta')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(root.querySelector('pre')?.textContent).toContain('Alpha')
  act(() => render(null, root))
})
