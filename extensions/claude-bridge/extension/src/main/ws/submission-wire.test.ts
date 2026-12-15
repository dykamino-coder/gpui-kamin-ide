import { expect, it } from 'vitest'
import { wireCases, invalidWireCases } from '@kamin/bridge-submissions/fixtures'
import { normalizeSubmissionFrame, serializeSubmissionFrame, SubmissionContractError } from '@kamin/bridge-submissions'
import { readFrame } from './inbound-frames'

for (const sample of wireCases) it(`wire 1.0.179 compatibility: ${sample.name}`, () => {
  expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
  expect(serializeSubmissionFrame(sample.frame)).toBe(sample.json)
  expect(normalizeSubmissionFrame({ ...sample.frame, futureOptional: true })).toEqual(sample.frame)
  if (sample.frame.type === 'session:submission') {
    let received: unknown
    expect(readFrame(sample.json, frame => { received = frame })).toEqual({ kind: 'ok' })
    expect(received).toEqual(sample.frame)
  }
})

it('rejects malformed receipts before dispatch and continues with the next valid frame', () => {
  for (const value of invalidWireCases) {
    expect(() => normalizeSubmissionFrame(value)).toThrow(SubmissionContractError)
    let called = false
    expect(readFrame(JSON.stringify(value), () => { called = true }).kind).toBe('malformed')
    expect(called).toBe(false)
  }
  expect(readFrame('{"type":"session:submission","sessionId":"s1","id":"q1","future":null}', () => {}))
    .toEqual({ kind: 'ok' })
})

it('strips client service fields on send', () => {
  const sample = wireCases[0]!
  expect(serializeSubmissionFrame({ ...sample.frame, kept: null, engine: 'codex', preview: 'private', fallbackQueue: {} }))
    .toBe(sample.json)
})
