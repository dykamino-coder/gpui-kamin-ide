import { expect, it } from 'vitest'
import { wireCases, degradedWireCases, otherFamilyFrames, invalidWireCases } from '@kamin/bridge-submissions/fixtures'
import { normalizeSubmissionFrame, serializeSubmissionFrame, SubmissionContractError } from '@kamin/bridge-submissions'
import { trySendToClient } from '../core/pty/session-io'

for (const sample of wireCases)
  it(`wire 1.0.179 compatibility: ${sample.name}`, () => {
    // Old client -> new server, and new server -> previous client.
    expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
    expect(serializeSubmissionFrame(sample.frame)).toBe(sample.json)
    expect(normalizeSubmissionFrame({ ...sample.frame, futureOptional: { enabled: true } })).toEqual(sample.frame)
    expect(normalizeSubmissionFrame({ ...sample.frame, wireVersion: 1 })).toEqual({ ...sample.frame, wireVersion: 1 })
  })

for (const sample of degradedWireCases)
  it(`keeps a 1.0.179 send without its malformed context: ${sample.name}`, () => {
    expect(normalizeSubmissionFrame(JSON.parse(sample.json))).toEqual(sample.frame)
  })

it('publishes a refusal made before any session exists', () => {
  const sample = wireCases.find((c) => c.frame.type === 'session:submission' && !('sessionId' in c.frame))!
  const sent: string[] = []
  const ws = { readyState: 1, bufferedAmount: 0, send: (frame: string) => sent.push(frame) }
  expect(trySendToClient(ws as unknown as Parameters<typeof trySendToClient>[0], JSON.parse(sample.json))).toBe('sent')
  expect(sent).toEqual([sample.json])
})

it('passes frames of other message families through untouched', () => {
  for (const frame of otherFamilyFrames) expect(normalizeSubmissionFrame(frame)).toBe(frame)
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
