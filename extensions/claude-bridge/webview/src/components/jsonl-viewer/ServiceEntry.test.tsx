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
