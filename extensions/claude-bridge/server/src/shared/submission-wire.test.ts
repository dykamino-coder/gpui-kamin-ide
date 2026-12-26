import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { expect, it, vi } from 'vitest'
import {
  wireCases,
  degradedWireCases,
  otherFamilyFrames,
  invalidWireCases,
  refusedWireCases,
  degradedReceiptCases,
  unusableReceiptCases,
} from '@kamin/bridge-submissions/fixtures'
import {
  normalizeSubmissionFrame,
  readSubmissionFrame,
  serializeSubmissionFrame,
  SubmissionContractError,
} from '@kamin/bridge-submissions'
import { trySendToClient } from '../core/pty/session-io'
import * as logging from '../core/logging'

vi.mock('../core/logging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/logging')>()),
  warnLog: vi.fn(),
}))

const socket = () => {
  const sent: string[] = []
  const ws = { readyState: 1, bufferedAmount: 0, send: (frame: string) => sent.push(frame) }
  return { sent, ws: ws as unknown as Parameters<typeof trySendToClient>[0] }
}

for (const sample of wireCases)
  it(`wire 1.0.179/1.0.180 compatibility: ${sample.name}`, () => {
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

for (const sample of refusedWireCases)
  it(`refuses one message, naming it and the field: ${sample.name}`, () => {
    expect(readSubmissionFrame(JSON.parse(sample.json))).toEqual({ ok: false, refusal: sample.refusal })
  })

it('publishes a refusal made before any session exists', () => {
  const sample = wireCases.find((c) => c.frame.type === 'session:submission' && !('sessionId' in c.frame))!
  const { sent, ws } = socket()
  expect(trySendToClient(ws, JSON.parse(sample.json))).toBe('sent')
  expect(sent).toEqual([sample.json])
})

it('sends a receipt that fails its own contract without the failing field, and logs the field', () => {
  const warn = vi.mocked(logging.warnLog)
  warn.mockClear()
  const { sent, ws } = socket()
  const restore = { text: 'secret draft', attachments: [{ path: '', name: 'a.txt', ext: '.txt' }] }
  const receipt = { type: 'session:submission', sessionId: 's1', id: 'q1', state: 'cancelled', rejected: true, restore }
  expect(trySendToClient(ws, receipt as ServerMessage)).toBe('sent') // a receipt that breaks its contract
  expect(JSON.parse(sent[0]!)).toEqual({
    type: 'session:submission',
    sessionId: 's1',
    id: 'q1',
    state: 'cancelled',
    rejected: true,
  })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('without fields'), {
    type: 'session:submission',
    id: 'q1',
    fields: ['restore'],
  })
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret')
  // A receipt without an id names no row: not sent, logged with the field.
  expect(trySendToClient(ws, { type: 'session:submission', state: 'read' } as ServerMessage)).toBe('oversized')
  expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('could not be sent'), {
    type: 'session:submission',
    id: undefined,
    field: 'id',
  })
  expect(sent).toHaveLength(1)
})

it('passes frames of other message families through untouched', () => {
  for (const frame of otherFamilyFrames) {
    expect(normalizeSubmissionFrame(frame)).toBe(frame)
    expect(readSubmissionFrame(frame)).toEqual({ ok: true, frame, dropped: [] })
  }
})

it('the strict check rejects invalid fields and unknown versions without exposing content', () => {
  for (const value of invalidWireCases) {
    expect(() => normalizeSubmissionFrame(value)).toThrow(SubmissionContractError)
    try {
      normalizeSubmissionFrame(value)
    } catch (error) {
      expect((error as Error).message).not.toContain('secret')
    }
  }
})

it('reads receipts of a newer server without the fields that fail', () => {
  for (const sample of degradedReceiptCases)
    expect(readSubmissionFrame(JSON.parse(sample.json))).toEqual({
      ok: true,
      frame: sample.frame,
      dropped: sample.dropped,
    })
  for (const sample of unusableReceiptCases)
    expect(readSubmissionFrame(JSON.parse(sample.json))).toMatchObject({ ok: false, refusal: { field: sample.field } })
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

it('round-trips authoritative queue actions and drops malformed capabilities', () => {
  const frame = {
    type: 'session:submission',
    sessionId: 's',
    id: 'q',
    state: 'queued',
    actions: ['cancel', 'push', 'interrupt'],
  }
  expect(JSON.parse(serializeSubmissionFrame(frame))).toEqual(frame)
  expect(readSubmissionFrame({ ...frame, actions: ['future-action'] })).toEqual({
    ok: true,
    frame: { type: 'session:submission', sessionId: 's', id: 'q', state: 'queued' },
    dropped: ['actions'],
  })
})
