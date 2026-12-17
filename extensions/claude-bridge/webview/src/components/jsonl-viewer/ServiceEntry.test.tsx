import { expect, it } from 'vitest'
import type { VNode } from 'preact'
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
] as const)('keeps the specialised service body inside the compact disclosure: %j', (row, renderer) => {
  const node = ServiceEntry({ entry: { uuid: 'service', ...row } as JsonlEntryData })
  const children = node.props.children as VNode[]
  expect(node.type).toBe('details')
  expect(children[0]?.type).toBe('summary')
  expect(children[1]?.type).toBe(renderer)
})
