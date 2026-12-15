import { expect, it } from 'vitest'
import { wireCases, invalidWireCases } from '@kamin/bridge-submissions/fixtures'
import { normalizeSubmissionFrame, serializeSubmissionFrame, SubmissionContractError } from '@kamin/bridge-submissions'

for (const sample of wireCases)
  it(`wire 1.0.179 compatibility: ${sample.name}`, () => {
    // Old client -> new server, and new server -> previous client.
    expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
    expect(serializeSubmissionFrame(sample.frame)).toBe(sample.json)
    expect(normalizeSubmissionFrame({ ...sample.frame, futureOptional: { enabled: true } })).toEqual(sample.frame)
    expect(normalizeSubmissionFrame({ ...sample.frame, wireVersion: 1 })).toEqual({ ...sample.frame, wireVersion: 1 })
  })

it('rejects invalid required/optional fields and unknown versions without exposing content', () => {
  for (const value of invalidWireCases) expect(() => normalizeSubmissionFrame(value)).toThrow(SubmissionContractError)
})

it('does not serialize client state, view fields or attachment previews', () => {
  const sample = wireCases[1]!
  const frame = JSON.parse(sample.json)
  frame.submissionContext.original.attachments[0].dataUri = 'data:image/png;base64,private'
  Object.assign(frame, {
    engine: 'codex',
    kept: null,
    preview: 'private',
    truncated: true,
    fallbackQueue: { afterOrd: 1 },
  })
  expect(serializeSubmissionFrame(frame)).toBe(sample.json)
})
