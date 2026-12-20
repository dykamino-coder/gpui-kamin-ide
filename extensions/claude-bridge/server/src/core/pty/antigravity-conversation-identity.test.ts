import { describe, expect, it, vi } from 'vitest'
import { AntigravityConversationIdentity } from './antigravity-conversation-identity'

describe('Antigravity terminal conversation identity', () => {
  const resumed = '30af9b66-c0a6-40a8-95d3-85658961ef92'

  it.each([
    { input: `/resume ${resumed}\r`, incoming: resumed, inTurn: false, accepted: false },
    { input: `/resume ${resumed}\r`, incoming: 'unrelated', inTurn: false, accepted: false },
    { input: `/resume ${resumed}\r`, incoming: resumed, inTurn: true, accepted: false },
    { input: `/resume ${resumed}`, incoming: resumed, inTurn: false, accepted: false },
    { input: `/resume ${resumed}\x03ordinary\r`, incoming: resumed, inTurn: false, accepted: false },
    { input: `/resume ${resumed}\x1b[A\r`, incoming: resumed, inTurn: false, accepted: false },
    { input: '/resume title search\r', incoming: resumed, inTurn: false, accepted: false },
  ])('never authorizes resume through a hook: %j', ({ input, incoming, inTurn, accepted }) => {
    const identity = new AntigravityConversationIdentity()
    for (const ch of input) identity.input(ch)
    expect(identity.accepts('parent', 'Status', { conversationId: incoming, agent_state: 'idle' }, inTurn)).toBe(
      accepted,
    )
    if (accepted) {
      identity.committed()
      expect(identity.accepts('parent', 'Status', { conversationId: incoming, agent_state: 'idle' }, false)).toBe(false)
    }
  })

  it.each(['resume', 'switch', 'conversation'])('leaves /%s adoption to the owned journal', (name) => {
    const identity = new AntigravityConversationIdentity()
    identity.input(`/${name}\r`)
    expect(identity.accepts('parent', 'Status', { conversationId: resumed, agent_state: 'idle' }, false)).toBe(false)
    identity.committed()
    identity.input(`/${name}\r`)
    identity.cancelled()
    expect(identity.accepts('parent', 'Status', { conversationId: 'unrelated', agent_state: 'idle' }, false)).toBe(
      false,
    )
  })

  it('does not let an explicit resume adopt an observed child', () => {
    const identity = new AntigravityConversationIdentity()
    expect(identity.accepts('parent', 'PreInvocation', { conversationId: resumed }, true)).toBe(false)
    identity.input(`/resume ${resumed}\r`)
    expect(identity.accepts('parent', 'Status', { conversationId: resumed, agent_state: 'idle' }, false)).toBe(false)
  })

  it.each([
    '/cler\x1bODa\r',
    '/clear😀\x7f\r',
    '/clear😀\x1b[D\x1b[3~\r',
    '😀/clear\x01\x1b[3~\x05\r',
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

  it.each([
    ['plain', ['first text', '\r'], 1],
    ['chunked', ['fir', 'st', '\r'], 1],
    ['paste', ['\x1b[200~first\nsecond\x1b[201~', '\r'], 1],
    ['command', ['/rewind', '\r'], 0],
    ['empty', ['\r'], 0],
    ['cancelled', ['draft\x03', '\r'], 0],
  ] as const)('observes actual PTY text once (%s)', (_label, chunks, count) => {
    const identity = new AntigravityConversationIdentity(),
      text = vi.fn()
    for (const chunk of chunks) identity.input(chunk, text)
    expect(text).toHaveBeenCalledTimes(count)
  })

  it('keeps a candidate repeatable until its owner commits the transition', () => {
    const identity = new AntigravityConversationIdentity()
    identity.input('/clear\r')
    const candidate = { conversationId: 'next', agent_state: 'idle' }
    expect(identity.accepts('parent', 'Status', candidate, false)).toBe(true)
    // The first pointer write failed: the same native notification must retry.
    expect(identity.accepts('parent', 'Status', candidate, false)).toBe(true)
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
