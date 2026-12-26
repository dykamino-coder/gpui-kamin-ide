import { expect, it } from 'vitest'
import { receiptCases, receiptTime } from '@kamin/bridge-submissions/fixtures'
import { pendingSubmissionRows } from './submission-rows'
import type { Submission } from './submissions'
import type { JsonlEntryData } from '../types/jsonl'

// Rendering hides a local copy only behind the record that would confirm it:
// the same shared records, the same answer as the delivery path.
for (const scenario of receiptCases) it(`shared contract hides only confirmed copies: ${scenario.name}`, () => {
  const items = scenario.items.map(item => ({
    id: item.id, text: item.content, engine: item.engine, state: 'read', originatedHere: true,
    afterOrd: item.afterOrd, createdAt: receiptTime, timestamp: new Date(receiptTime).toISOString(),
  }) as Submission)
  for (const batch of scenario.batches) {
    const visible = pendingSubmissionRows(batch.entries as JsonlEntryData[], items).map(row => row.submissionId)
    expect(visible.sort()).toEqual(items.map(item => item.id).filter(id => !batch.confirmed.includes(id)).sort())
  }
})

it('scans each user row once for a queue of repeated sends', () => {
  const sends = Array.from({ length: 32 }, (_, i) => ({
    id: 'send-' + i, state: 'read', engine: 'codex', text: 'hello', afterOrd: 0,
    originatedHere: true, timestamp: new Date(receiptTime).toISOString(),
  } as Submission))
  let reads = 0
  const entries = Array.from({ length: 16 }, (_, i) => ({
    type: 'user', uuid: 'stored-' + i, engine: 'codex', _ord: i + 1,
    get message() { reads++; return { role: 'user', content: 'hello' } },
  }))
  const visible = pendingSubmissionRows(entries, sends).map(row => row.submissionId)
  expect(visible).toEqual(sends.slice(16).map(item => item.id))
  // One pass may read a row both as a prompt and as content blocks.
  expect(reads).toBeLessThanOrEqual(entries.length * 3)
})
