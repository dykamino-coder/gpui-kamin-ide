import { expect, it } from 'vitest'
import {
  wireCases,
  degradedWireCases,
  otherFamilyFrames,
  invalidWireCases,
  degradedReceiptCases,
  unusableReceiptCases,
} from '@kamin/bridge-submissions/fixtures'
import { normalizeSubmissionFrame, serializeSubmissionFrame, SubmissionContractError } from '@kamin/bridge-submissions'
import { readFrame } from '@kamin/bridge-client/host'

for (const sample of wireCases) it(`wire 1.0.179/1.0.180 compatibility: ${sample.name}`, () => {
  expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
  expect(serializeSubmissionFrame(sample.frame)).toBe(sample.json)
  expect(normalizeSubmissionFrame({ ...sample.frame, futureOptional: true })).toEqual(sample.frame)
  if (sample.frame.type === 'session:submission') {
    let received: unknown
    expect(readFrame(sample.json, frame => { received = frame })).toEqual({ kind: 'ok' })
    expect(received).toEqual(sample.frame)
  }
})

for (const sample of degradedWireCases) it(`sends without a malformed context: ${sample.name}`, () => {
  expect(serializeSubmissionFrame(JSON.parse(sample.json))).toBe(JSON.stringify(sample.frame))
})

it('dispatches frames of other message families unchanged', () => {
  for (const frame of otherFamilyFrames) {
    let received: unknown
    expect(readFrame(JSON.stringify(frame), (msg) => { received = msg })).toEqual({ kind: 'ok' })
    expect(received).toEqual(frame)
  }
})

it('dispatches a newer server’s receipt without the fields that fail, and skips one that names no message', () => {
  for (const sample of degradedReceiptCases) {
    let received: unknown
    expect(readFrame(sample.json, (msg) => { received = msg }))
      .toEqual({ kind: 'ok', type: 'session:submission', dropped: sample.dropped })
    expect(received).toEqual(sample.frame)
  }
  for (const sample of unusableReceiptCases) {
    let called = false
    expect(readFrame(sample.json, () => { called = true }))
      .toEqual({ kind: 'skipped', type: 'session:submission', bytes: sample.json.length, field: sample.field })
    expect(called).toBe(false)
  }
  expect(readFrame('{"type":"session:submission","sessionId":"s1","id":"q1","future":null}', () => {}))
    .toEqual({ kind: 'ok' })
})

it('the strict check still names every invalid frame', () => {
  for (const value of invalidWireCases) expect(() => normalizeSubmissionFrame(value)).toThrow(SubmissionContractError)
})

it('strips client service fields on send', () => {
  const sample = wireCases[0]!
  expect(serializeSubmissionFrame({ ...sample.frame, kept: null, engine: 'codex', preview: 'private', fallbackQueue: {} }))
    .toBe(sample.json)
})
