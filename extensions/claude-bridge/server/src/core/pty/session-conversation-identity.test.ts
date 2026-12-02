import { describe, expect, it, vi } from 'vitest'
import { acknowledgeConversationIdentity, declareConversationIdentity } from './session-conversation-identity'
import type { PtySession } from './types'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send: (value: unknown) => void }, value: unknown) => ws.send(value),
}))

describe('versioned conversation declaration', () => {
  it('publishes the current identity, preserves aliases and only accepts its exact acknowledgement', () => {
    const send = vi.fn()
    const link = vi.fn()
    const session = { id: 'live', ws: { send } } as unknown as PtySession
    declareConversationIdentity(session, 'before', link)
    expect(acknowledgeConversationIdentity(session, 'before', 1)).toBe(true)
    declareConversationIdentity(session, 'after', link)
    expect(session.cliConversationId).toBe('after')
    expect(session.conversationAliases).toEqual(['before'])
    expect(link).toHaveBeenCalledExactlyOnceWith('before', 'after')
    expect(acknowledgeConversationIdentity(session, 'before', 1)).toBe(false)
    expect(acknowledgeConversationIdentity(session, 'after', 1)).toBe(false)
    expect(acknowledgeConversationIdentity(session, 'after', 2)).toBe(true)
    declareConversationIdentity(session, 'after', link)
    expect(send).toHaveBeenLastCalledWith({
      type: 'session:conversation-id',
      sessionId: 'live',
      conversationId: 'after',
      revision: 2,
    })
    expect(link).toHaveBeenCalledTimes(1)
  })
})
