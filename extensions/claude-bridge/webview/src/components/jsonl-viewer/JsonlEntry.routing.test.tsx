// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { prepareJsonlRow } from './JsonlEntry'
import { AssistantEntry } from './AssistantEntry'
import { ServiceEntry } from './ServiceEntry'

it.each(['claude', 'codex', 'antigravity'])('keeps %s generated images in the assistant renderer', engine => {
  const entry: JsonlEntryData = { type: 'assistant', engine, message: { role: 'assistant', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
  ] } }
  expect(prepareJsonlRow({ entry })?.().type).toBe(AssistantEntry)
})

it('shows the selected agent’s own messages while its deliveries remain service entries in the main chat', () => {
  const entry = { type: 'assistant', isSidechain: true, agentId: 'helper',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Agent answer' }] } } as JsonlEntryData
  expect(prepareJsonlRow({ entry })?.().type).toBe(ServiceEntry)
  expect(prepareJsonlRow({ entry, transcriptScope: 'agent' })?.().type).toBe(AssistantEntry)
})

it('keeps peer delivery envelopes as service entries in the agent reader too', () => {
  const entry: JsonlEntryData = { type: 'user', message: { role: 'user', content:
    '<teammate-message teammate_id="other">Peer report</teammate-message>' } }
  expect(prepareJsonlRow({ entry, transcriptScope: 'agent' })?.().type).toBe(ServiceEntry)
})
