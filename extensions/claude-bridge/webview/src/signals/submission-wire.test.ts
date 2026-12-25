import { expect, it } from 'vitest'
import { wireCases, degradedWireCases, otherFamilyFrames, invalidWireCases } from '@kamin/bridge-submissions/fixtures'
import { normalizeSubmissionFrame, serializeSubmissionFrame, SubmissionContractError, receiptForView } from '@kamin/bridge-submissions'

for (const sample of wireCases) it(`wire 1.0.179 compatibility: ${sample.name}`, () => {
  expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
  expect(serializeSubmissionFrame(sample.frame)).toBe(sample.json)
  expect(normalizeSubmissionFrame({ ...sample.frame, futureOptional: null })).toEqual(sample.frame)
})

it('keeps a send without its malformed context and leaves other families alone', () => {
  for (const sample of degradedWireCases) expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
  for (const frame of otherFamilyFrames) expect(normalizeSubmissionFrame(frame)).toBe(frame)
})

it('rejects unknown versions, malformed known fields and wire nulls', () => {
  for (const value of invalidWireCases) expect(() => normalizeSubmissionFrame(value)).toThrow(SubmissionContractError)
})

it('keeps view previews distinct from wire receipts', () => {
  const sample = wireCases[2]!
  if (sample.frame.type !== 'session:submission') throw new Error('Expected receipt fixture')
  const view = receiptForView({ ...sample.frame, kept: null })
  expect(view.text).toBeUndefined()
  expect(view.preview).toBe('hello')
  expect(view.kept).toBeNull()
  expect(serializeSubmissionFrame({ ...sample.frame, ...view, text: 'hello' })).toBe(sample.json)
})
