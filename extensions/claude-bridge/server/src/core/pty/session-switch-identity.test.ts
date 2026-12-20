import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import {
  acknowledgeConversationIdentity,
  continueConversationIdentity,
  declareConversationIdentity,
  holdConversationIdentity,
} from './session-conversation-identity'
import { deferSessionPublication, holdSessionPublication } from './session-publication'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send: (value: unknown) => void }, value: unknown) => ws.send(value),
}))

// The client library takes every announcement on its link as the chat's
// conversation (packages/client session/bridge-session.ts): what reaches the
// socket during a switch is what the chat routes to.
const chat = () => {
  const send = vi.fn()
  const ws = { send }
  const source = { id: 'chat', state: 'running', ws } as unknown as PtySession
  const target = { id: 'joining', state: 'running', ws } as unknown as PtySession
  const announced = () =>
    send.mock.calls
      .map(([frame]) => frame as { type: string; sessionId: string; conversationId: string; continues?: string })
      .filter((frame) => frame.type === 'session:conversation-id')
  return { send, source, target, announced }
}

/** Frames the hold must also judge: names a server never sends with these fields. */
const outsideContract = (frame: object) => frame as ServerMessage

describe('conversation identity during an engine switch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('publishes only the committed target, once, however long the target takes', () => {
    const { source, target, announced, send } = chat()
    declareConversationIdentity(source, 'native-claude')
    send.mockClear()
    const hold = holdConversationIdentity(source)
    // A preparation far longer than the retry interval (a loaded machine).
    vi.advanceTimersByTime(30_000)
    continueConversationIdentity(target, source)
    declareConversationIdentity(target, 'shared')
    vi.advanceTimersByTime(30_000)
    expect(announced()).toEqual([])
    hold.finish(target)
    hold.finish(null)
    vi.advanceTimersByTime(30_000)
    expect(new Set(announced().map((frame) => frame.conversationId))).toEqual(new Set(['shared']))
    expect(announced()[0]).toMatchObject({ sessionId: 'joining', continues: 'native-claude' })
  })

  it('never shows a rolled-back target and resumes the unacknowledged source', () => {
    const { source, target, announced, send } = chat()
    declareConversationIdentity(source, 'native-claude')
    send.mockClear()
    const hold = holdConversationIdentity(source)
    continueConversationIdentity(target, source)
    declareConversationIdentity(target, 'shared')
    hold.finish(null)
    hold.finish(target)
    vi.advanceTimersByTime(5_000)
    expect(announced().every((frame) => frame.conversationId === 'native-claude')).toBe(true)
    expect(announced().length).toBeGreaterThan(1)
    expect(acknowledgeConversationIdentity(source, 'native-claude', 1)).toBe(true)
    const settled = announced().length
    vi.advanceTimersByTime(5_000)
    expect(announced()).toHaveLength(settled)
  })

  it('an acknowledged source is not announced again after a rollback', () => {
    const { source, announced, send } = chat()
    declareConversationIdentity(source, 'native-claude')
    acknowledgeConversationIdentity(source, 'native-claude', 1)
    send.mockClear()
    holdConversationIdentity(source).finish(null)
    vi.advanceTimersByTime(5_000)
    expect(announced()).toEqual([])
  })
})

describe('publication hold', () => {
  it.each([
    [{ type: 'mcp:result-ack', requestId: 'r', accepted: true }, true],
    [{ type: 'mcp:receipt-ack', requestId: 'r', taskOwner: 'o', executorId: 'e' }, true],
    // Not a receipt: names no client message, or carries the chat's identity.
    [{ type: 'mcp:result-ack', accepted: true }, false],
    [{ type: 'session:conversation-id-ack', requestId: 'r', conversationId: 'c' }, false],
    [{ type: 'mcp:receipt-ack', requestId: 'r', continues: 'native-claude' }, false],
    // A request or chat content is history, whatever correlation it carries.
    [{ type: 'mcp:request', requestId: 'r' }, false],
    [{ type: 'session:output', data: 'x' }, false],
  ])('only receipts without chat identity pass a hold: %j', (frame, passes) => {
    const publication = holdSessionPublication('held-chat')
    const sent = deferSessionPublication(outsideContract({ ...frame, sessionId: 'held-chat' }), 10, vi.fn())
    expect(sent).toBe(passes ? undefined : 'held')
    publication.finish(true)
  })

  it('replays the held cut once', () => {
    const publication = holdSessionPublication('held-chat')
    const replay = vi.fn()
    expect(deferSessionPublication({ type: 'session:output', sessionId: 'held-chat', data: '' }, 10, replay)).toBe(
      'held',
    )
    publication.finish(false)
    publication.finish(false)
    publication.finish(true)
    expect(replay).toHaveBeenCalledTimes(1)
    expect(
      deferSessionPublication({ type: 'session:output', sessionId: 'held-chat', data: '' }, 10, replay),
    ).toBeUndefined()
  })
})
