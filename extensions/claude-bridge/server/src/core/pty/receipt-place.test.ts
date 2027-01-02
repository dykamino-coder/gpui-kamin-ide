import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { publishSubmission, replaySubmissionReceipts } from './submission-receipts'
import { streamEntry } from './stream-delivery'

interface Frame {
  type: string
  id?: string
  afterMessage?: string
}
vi.mock('./session-io', () => ({
  WS_SEND_MAX_BUFFER: 1 << 20,
  sendToClient: (ws: { send: (frame: unknown) => void }, frame: unknown) => ws.send(frame),
  trySendToClient: (ws: { send: (frame: unknown) => void }, frame: unknown) => (ws.send(frame), 'sent'),
}))

it('a command keeps the answer it was asked beside, also for a client that comes back', () => {
  const frames: Frame[] = []
  const session = { id: 's', engine: 'claude', ws: { send: (f: Frame) => frames.push(f) } } as unknown as PtySession
  const write = (id: string, streaming: boolean, isSidechain = false) =>
    streamEntry(session, { type: 'assistant', isSidechain, message: { id, content: [] }, __streaming: streaming })
  const tell = (id: string, text: string, state: 'queued' | 'sending' | 'read') =>
    publishSubmission(session, { id, text, state, localResponse: '' })
  const place = (id: string) =>
    frames.filter((f) => f.type === 'session:submission' && f.id === id).at(-1)?.afterMessage

  write('first', true)
  // It waits: what is written when it leaves the queue counts.
  tell('side', '/btw what is this', 'queued')
  expect(place('side')).toBeUndefined()
  write('first', false)
  write('second', true)
  write('of an agent', true, true)
  tell('side', '/btw what is this', 'sending')
  expect(place('side')).toBe('second')
  write('second', false)
  write('third', true)
  tell('side', '/btw what is this', 'read')
  expect(place('side')).toBe('second')
  // A message has a row of its own in the transcript.
  tell('message', 'what is this', 'sending')
  expect(place('message')).toBeUndefined()
  write('third', false)
  tell('idle', '/btw and this', 'sending')
  write('fourth', true)
  tell('idle', '/btw and this', 'read')
  expect(place('idle')).toBeUndefined()

  frames.length = 0
  replaySubmissionReceipts(session)
  expect(place('side')).toBe('second')
  expect(place('idle')).toBeUndefined()
})
