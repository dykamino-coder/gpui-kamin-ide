import assert from 'node:assert/strict'
import { test } from 'node:test'
import { receiptCases, receiptTime } from '../../server/packages/submission-contract/fixtures.js'
import { WorkspacePresentation } from '../src/presentation.js'
import type { SubmissionUpdate } from '../../server/packages/submission-contract/index.js'

for (const scenario of receiptCases) test(`shared contract: ${scenario.name}`, () => {
  const host = new WorkspacePresentation((channel, ...args) => {
    host.observe({ kind: 'event', channel, args })
  }, () => [])
  for (const item of scenario.items) host.observe({ kind: 'event', channel: 'session:submission', args: ['tab', {
    id: item.id, text: item.content, engine: item.engine, state: 'uncertain', createdAt: receiptTime,
  }] })
  for (const batch of scenario.batches) {
    if (batch.reconnect) for (const item of scenario.items) host.observe({
      kind: 'event', channel: 'session:submission', args: ['tab', { id: item.id, state: 'uncertain', snapshot: true }],
    })
    host.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', batch.entries] })
    const confirmed = host.snapshot().filter(frame => frame.channel === 'session:submission')
      .map(frame => (Array.isArray(frame.args) ? frame.args[1] : undefined) as SubmissionUpdate | undefined)
      .filter(receipt => receipt?.committed).map(receipt => receipt!.id).sort()
    assert.deepEqual(confirmed, [...batch.confirmed].sort())
  }
})
