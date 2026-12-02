import { describe, expect, it, vi } from 'vitest'
import { AntigravityConversationIdentity } from './antigravity-conversation-identity'

describe('Antigravity terminal conversation identity', () => {
  it.each([
    '/cler\x1bODa\r',
    '/cler\x1b[Da\x1b[I\r',
    '\x1b[O/clear\x1b[1;3R\r',
    '\x1b]7501;?\x07/clear\r',
    '\x1b[200~/clear\x1b[201~\r',
  ])('recognizes a submitted command across split terminal frames: %j', (input) => {
    const identity = new AntigravityConversationIdentity()
    for (const ch of input) identity.input(ch)
    expect(identity.accepts('parent', 'PreInvocation', { conversationId: 'next' }, false)).toBe(true)
  })

  it.each([
    '\x1b[200~example\n/clear\nmore\x1b[201~\r',
    '/clear\x03ordinary\r',
    '/clear\x15ordinary\r',
    '/clear\x1b[A\r',
  ])('does not mistake a draft, paste or unknown history edit for clear: %j', (input) => {
    const identity = new AntigravityConversationIdentity()
    for (const ch of input) identity.input(ch)
    expect(identity.accepts('parent', 'PreInvocation', { conversationId: 'child' }, false)).toBe(false)
  })

  it('follows an edited clear and a new parent announced after thirty seconds', () => {
    const identity = new AntigravityConversationIdentity()
    identity.input('/cler\x1b[Da\r')
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    try {
      expect(identity.accepts('parent', 'PreInvocation', { conversationId: 'next' }, false)).toBe(true)
      expect(identity.accepts('next', 'Status', { conversationId: 'child', agent_state: 'idle' }, true)).toBe(false)
    } finally {
      now.mockRestore()
    }
  })

  it('recognizes clear after Esc closes a native panel', () => {
    const identity = new AntigravityConversationIdentity()
    identity.input('\x1b')
    identity.input('/clear\r')
    expect(identity.accepts('parent', 'Status', { conversationId: 'next', agent_state: 'idle' }, false)).toBe(true)
  })

  it('does not authorize a child idle status merely because a panel closed', () => {
    const identity = new AntigravityConversationIdentity()
    identity.input('\x1b')
    identity.input('ordinary prompt\r')
    expect(identity.accepts('parent', 'Status', { conversationId: 'child', agent_state: 'idle' }, false)).toBe(false)
  })
})
