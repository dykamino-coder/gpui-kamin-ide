import { beforeEach, expect, it } from 'vitest'
import { receiptCases, receiptTime } from '../../../server/packages/submission-contract/fixtures.js'
import { jsonlEntriesByTab } from './jsonl'
import { noteSubmissionRows, receiveSubmission, submissions, type Submission } from './submissions'
import type { JsonlEntryData } from '../types/jsonl'

beforeEach(() => { submissions.value = new Map(); jsonlEntriesByTab.value = new Map() })
for (const scenario of receiptCases) it(`shared contract: ${scenario.name}`, () => {
  const tab = scenario.name
  submissions.value = new Map([[tab, scenario.items.map(item => ({
    id: item.id, text: item.content, engine: item.engine, state: 'uncertain',
    afterOrd: item.afterOrd, createdAt: receiptTime, timestamp: new Date(receiptTime).toISOString(),
  }) as Submission)]])
  for (const batch of scenario.batches) {
    if (batch.reconnect) for (const item of scenario.items) receiveSubmission(tab, {
      id: item.id, state: 'uncertain', snapshot: true,
    })
    const entries = batch.entries as JsonlEntryData[]
    jsonlEntriesByTab.value = new Map([[tab, entries]])
    noteSubmissionRows(tab, entries)
    expect(submissions.value.get(tab)!.filter(item => item.committed).map(item => item.id).sort())
      .toEqual([...batch.confirmed].sort())
  }
})
