import { describe, expect, it, vi } from 'vitest'
import { AntigravityConversationIdentity } from './antigravity-conversation-identity'

describe('Antigravity terminal conversation identity', () => {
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
