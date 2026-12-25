// What a message carries (the history its chat still owes the engine) is taken
// with the message, or free for the next one.
import { expect, it, vi } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import { prepareHeld, type HeldSubmission } from './codex-held-submissions'
import { CodexSteers } from './codex-steered-submissions'
import { preparedSubmission } from './input-transaction'

vi.mock('./session-io', () => ({ sendToClient: () => {} }))

const carrying = (text: string) => {
  const accepted = vi.fn()
  const released = vi.fn()
  return { accepted, released, prepare: () => ({ text, accepted, released }) }
}

it.each([true, false])('a message typed into a terminal settles its history once (sent: %s)', (sent) => {
  const f = carrying('history\nhello')
  const written = vi.fn()
  const message = preparedSubmission({ text: 'hello', prepare: f.prepare, written })!
  expect(message.text).toBe('history\nhello')
  message.written!(sent)
  expect([f.accepted.mock.calls.length, f.released.mock.calls.length]).toEqual(sent ? [1, 0] : [0, 1])
  expect(written).toHaveBeenCalledWith(sent)
})

it('a message too long for the terminal frees its history', () => {
  const f = carrying('x'.repeat(131_073))
  expect(preparedSubmission({ text: 'hello', prepare: f.prepare })).toBeNull()
  expect(f.released).toHaveBeenCalledOnce()
})

it.each(['stored', 'turn ended', 'engine switched'])('a message sent into a running ChatGPT turn: %s', (end) => {
  const f = carrying('history\nhello')
  const steers = new CodexSteers({ id: 's', ws: null } as unknown as PtySession)
  const item: HeldSubmission = { id: 'm', text: 'hello', userText: 'hello', createdAt: 1, cutIn: true, ...f }
  expect(prepareHeld(item)).toBe('history\nhello')
  const event = (kind: string, id: object) => ({ kind, threadId: 't', turnId: 'u', ...id }) as unknown as AgentEvent
  steers.observe(event('turn.requestAccepted', { clientUserMessageId: 'm' }), true)
  expect(steers.waits(item)).toBe(true)
  expect(f.accepted).not.toHaveBeenCalled()
  if (end === 'stored') steers.observe(event('message.user', { id: 'row' }), true)
  else if (end === 'turn ended') steers.ended()
  else steers.retire()
  expect([f.accepted.mock.calls.length, f.released.mock.calls.length]).toEqual(end === 'stored' ? [1, 0] : [0, 1])
})
