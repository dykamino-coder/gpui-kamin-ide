import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wireCases, degradedWireCases, otherFamilyFrames, invalidWireCases } from '@kamin/bridge-submissions/fixtures'
import { normalizeSubmissionFrame, serializeSubmissionFrame, SubmissionContractError, receiptForView } from '@kamin/bridge-submissions'

for (const sample of wireCases) test(`wire 1.0.179 compatibility: ${sample.name}`, () => {
  assert.deepEqual(normalizeSubmissionFrame(JSON.parse(sample.json)), sample.frame)
  assert.equal(serializeSubmissionFrame(sample.frame), sample.json)
  assert.deepEqual(normalizeSubmissionFrame({ ...sample.frame, futureOptional: [] }), sample.frame)
})

test('keeps a send without its malformed context and leaves other families alone', () => {
  for (const sample of degradedWireCases) assert.deepEqual(normalizeSubmissionFrame(JSON.parse(sample.json)), sample.frame)
  for (const frame of otherFamilyFrames) assert.equal(normalizeSubmissionFrame(frame), frame)
})

test('rejects malformed messages and unsupported versions', () => {
  for (const value of invalidWireCases) assert.throws(() => normalizeSubmissionFrame(value), SubmissionContractError)
})

test('host state and view fields never become server fields', () => {
  const sample = wireCases[2]!
  if (sample.frame.type !== 'session:submission') throw new Error('Expected receipt fixture')
  const local = { ...sample.frame, kept: { bytes: 5 }, engine: 'codex', fallbackQueue: { afterOrd: 1, enqueuedAt: 179 } }
  const view = receiptForView(local)
  assert.equal(view.text, undefined)
  assert.equal(view.preview, 'hello')
  assert.equal(serializeSubmissionFrame(local), sample.json)
})
