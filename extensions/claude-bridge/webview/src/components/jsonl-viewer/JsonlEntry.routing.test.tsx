// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { prepareJsonlRow } from './JsonlEntry'
import { AssistantEntry } from './AssistantEntry'
import { ServiceEntry } from './ServiceEntry'
import { RowResults } from './row-results'

/** The component that draws the row, behind the wrapper that hands it its results. */
function drawnBy(row: Parameters<typeof prepareJsonlRow>[0]) {
  const drawn = prepareJsonlRow(row)?.()
  return drawn?.type === RowResults ? drawn.props.children().type : drawn?.type
}

it.each(['claude', 'codex', 'antigravity'])('keeps %s generated images in the assistant renderer', engine => {
  const entry: JsonlEntryData = { type: 'assistant', engine, message: { role: 'assistant', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
  ] } }
  expect(drawnBy({ entry })).toBe(AssistantEntry)
})

it.each([{ isSidechain: true }, { agentId: 'helper' }, { subagentId: 'helper' }])(
  'shows the selected agent’s own messages and keeps its deliveries separate in the main chat (%j)', origin => {
    const entry = { type: 'assistant', ...origin,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Agent answer' }] } } as JsonlEntryData
    expect(drawnBy({ entry })).toBe(ServiceEntry)
    expect(drawnBy({ entry, transcriptScope: 'agent' })).toBe(AssistantEntry)
  },
)

it('keeps peer delivery envelopes as service entries in the agent reader too', () => {
  const entry: JsonlEntryData = { type: 'user', message: { role: 'user', content:
    '<teammate-message teammate_id="other">Peer report</teammate-message>' } }
  expect(drawnBy({ entry, transcriptScope: 'agent' })).toBe(ServiceEntry)
})
