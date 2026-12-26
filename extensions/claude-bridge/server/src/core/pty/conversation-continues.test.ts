// One conversation is one history entry however many engines it used (live
// acceptance 1.0.180, K2): an identity that takes over from another of the
// same chat says so, and a new conversation in the same session does not.
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import {
  acknowledgeConversationIdentity,
  continueConversationIdentity,
  declareConversationIdentity,
} from './session-conversation-identity'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send: (value: unknown) => void }, value: unknown) => ws.send(value),
}))

const live = (engine: string, extra: object = {}) =>
  ({ id: `s-${engine}`, engine, state: 'stopped', ws: { send: vi.fn() }, ...extra }) as unknown as PtySession
const announced = (session: PtySession) =>
  (session.ws as unknown as { send: ReturnType<typeof vi.fn> }).send.mock.calls.map(([frame]) => frame)

it.each(['claude', 'codex', 'antigravity'])(
  'the chat a switch moves to %s continues the identity it replaces',
  (engine) => {
    const leaving = live('claude')
    declareConversationIdentity(leaving, 'claude-native')
    const joining = live(engine, { conversation: { id: 'shared-chat', dir: '/x' } })
    continueConversationIdentity(joining, leaving)
    declareConversationIdentity(joining, 'engine-native')
    expect(announced(joining).at(-1)).toMatchObject({ conversationId: 'shared-chat', continues: 'claude-native' })
    acknowledgeConversationIdentity(joining, 'shared-chat', 1)
    // A later switch keeps the shared id: nothing to replace.
    const next = live('claude', { conversation: { id: 'shared-chat', dir: '/x' } })
    continueConversationIdentity(next, joining)
    declareConversationIdentity(next, 'another-native')
    expect(announced(next).at(-1)).not.toHaveProperty('continues')
  },
)

it.each(['claude', 'codex', 'antigravity'])('preserves an unacknowledged history replacement through %s', (engine) => {
  const first = live('claude')
  declareConversationIdentity(first, 'original-history-id')
  const second = live(engine, { conversation: { id: 'shared-chat', dir: '/x' } })
  continueConversationIdentity(second, first)
  declareConversationIdentity(second, 'second-native')
  const third = live('codex', { conversation: { id: 'shared-chat', dir: '/x' } })
  continueConversationIdentity(third, second)
  declareConversationIdentity(third, 'third-native')
  expect(announced(third).at(-1)).toMatchObject({ conversationId: 'shared-chat', continues: 'original-history-id' })
})

it('a successor journal continues its chat; a new conversation in the session does not', () => {
  const session = live('codex')
  declareConversationIdentity(session, 'first')
  declareConversationIdentity(session, 'compacted')
  expect(announced(session).at(-1)).toMatchObject({ conversationId: 'compacted', continues: 'first' })
  declareConversationIdentity(session, 'new-thread', undefined, false)
  expect(announced(session).at(-1)).toMatchObject({ conversationId: 'new-thread' })
  expect(announced(session).at(-1)).not.toHaveProperty('continues')
})
