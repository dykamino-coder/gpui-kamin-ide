import { describe, expect, it } from 'vitest'
import { AntigravityConversationIdentity } from './antigravity-conversation-identity'

describe('Antigravity terminal conversation identity', () => {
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
