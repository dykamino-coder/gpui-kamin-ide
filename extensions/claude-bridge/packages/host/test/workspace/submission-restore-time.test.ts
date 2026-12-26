import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceSubmissionState } from '../../submission-state.js'
import { WorkspacePresentation } from '../../presentation.js'

// A message the host filed keeps the time it was sent. After a restart its
// receipt (now "uncertain") is drawn at that time among the chat's rows, not
// as the newest row "just now" below everything sent since.

function host(storage: WorkspaceSubmissionState) {
  const state: WorkspacePresentation = new WorkspacePresentation((channel, ...args) =>
    state.observe({ kind: 'event', channel, args }), () => [], storage)
  const receipts = () =>
    state.snapshot().filter((f) => f.channel === 'session:submission').map((f) => (f.args as any)[1])
  return { state, receipts }
}

function storageFor(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-restore-time-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  return new WorkspaceSubmissionState(root, root, 'ws://fixture', 'synthetic-restore-token')
}

test('a filed message keeps its send time across a restart', async (t) => {
  const storage = storageFor(t)
  const before = host(storage)
  const sentAt = Date.now()
  assert.equal(await before.state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['a', 'sent before the restart', '1'] }), true)
  const filed = before.receipts()[0]
  assert.ok(filed.createdAt >= sentAt && filed.createdAt <= Date.now())
  const after = host(storage)
  after.state.restored.load(new Set(['a']))
  const [restored] = after.receipts()
  assert.equal(restored.state, 'uncertain')
  assert.equal(restored.createdAt, filed.createdAt)
})

test('a message filed before receipts carried a time gets the time it was queued', async (t) => {
  const storage = storageFor(t)
  await storage.save({
    submissions: [
      {
        tabId: 'a',
        digest: createHash('sha256').update('old reply').digest('hex'),
        bytes: 9,
        receipt: { id: 'old', text: 'old reply', state: 'queued', cancelable: true, fallbackQueue: { afterOrd: -1, enqueuedAt: 1_796_835_025_288 } },
      },
    ],
    consumedRows: [],
  })
  const after = host(storage)
  after.state.restored.load(new Set(['a']))
  const [restored] = after.receipts()
  assert.equal(restored.state, 'uncertain')
  assert.equal(restored.createdAt, 1_796_835_025_288)
})
