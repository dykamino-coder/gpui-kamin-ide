import { expect, it } from 'vitest'
import { CodexTranscriptProjector } from '../codex/transcript'
import { prepareDelivery } from './prepare-delivery'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from './log-read'

// Codex 0.170.0 exposes only a contextCompaction item. The corresponding
// native replacement_history holds encrypted_content, not a plaintext summary.
const projector = new CodexTranscriptProjector('/work')
projector.project({
  kind: 'session.started',
  threadId: 'codex-native',
  at: 0,
  engine: 'codex',
  model: 'gpt-5.5',
  resumed: false,
})
const boundary = projector.project({
  kind: 'context.compaction',
  threadId: 'codex-native',
  turnId: 'turn',
  id: 'compact',
  at: 1,
})[0]!
const row = (entry: JsonlEntry, i: number): LogItem => ({ entry, offset: i * 100, end: (i + 1) * 100 })
const history = [
  row(
    {
      type: 'user',
      uuid: 'old-image',
      engine: 'codex',
      sessionId: 'codex-native',
      message: { role: 'user', content: 'The pre-compaction context' },
    },
    0,
  ),
  row(boundary, 1),
]

it.each(['claude', 'codex', 'antigravity'] as const)(
  'delivers the open original history despite opaque compaction to %s',
  (target) => {
    expect(
      prepareDelivery(null, history, { conversationId: 'chat', engine: 'codex', target, model: null }, undefined),
    ).toEqual({ items: history })
  },
)

it('keeps the existing native session usable with its own opaque compaction', () => {
  expect(
    prepareDelivery(
      { engine: 'codex', nativeId: 'codex-native' },
      history,
      { conversationId: 'chat', engine: 'codex', target: 'codex', model: null },
      undefined,
    ).items,
  ).toEqual([])
})

it('gives a completed summary beside the archived originals', () => {
  const summary: JsonlEntry = {
    type: 'user',
    uuid: 'summary',
    engine: 'antigravity',
    sessionId: 'agy-native',
    isCompactSummary: true,
    message: { role: 'user', content: 'The actual compacted context' },
  }
  expect(
    prepareDelivery(
      null,
      [...history, row(summary, 2)],
      { conversationId: 'chat', engine: 'antigravity', target: 'claude', model: null },
      undefined,
    ).items,
  ).toEqual([...history, row(summary, 2)])
})
