import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { acceptSessionTitle, recallConversationTitle } from './session-title'
import { declareConversationIdentity } from './session-conversation-identity'

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))

// Live 1.0.165: Kill of "One Word Reply Test" in the dashboard, and the chat
// came back as a session named by its raw id. Its CLI showed the title before
// it named its conversation, and a title it then repeats is no change, so the
// title was never filed under the conversation. It is filed when the
// conversation is named.
it('a title shown before the conversation is named still carries over to a new session of it', () => {
  const killed = session({ id: 'killed', state: 'exited' } as Partial<PtySession>)
  acceptSessionTitle(killed, 'One Word Reply Test', 'osc')
  declareConversationIdentity(killed, 'conversation-early')
  acceptSessionTitle(killed, 'One Word Reply Test', 'osc')
  expect(recallConversationTitle(session(), ['conversation-early'])).toEqual({
    title: 'One Word Reply Test',
    source: 'osc',
  })
})

const session = (over: Partial<PtySession> = {}) => ({ sessionTitle: null, ...over }) as unknown as PtySession

it('uses the generated saved name instead of the first prompt', () => {
  const live = session({ tokenId: 'title-owner' })
  acceptSessionTitle(live, 'C:\\Projects\\cmscompilation please continue', 'prompt')
  acceptSessionTitle(live, 'CMS compilation', 'ai')
  expect(live.sessionTitle).toBe('CMS compilation')
})

it("does not recall another token's conversation title", () => {
  acceptSessionTitle(session({ tokenId: 'title-owner', cliConversationId: 'private-title' }), 'Matrix', 'custom')
  expect(recallConversationTitle(session({ tokenId: 'another-owner' }), ['private-title'])).toBeNull()
})

// A chat whose CLI was killed comes back as a new session of the same
// conversation. Its title came from the old CLI (terminal title, ai-title) and
// the new one says nothing until its next turn: the dashboard showed a raw id.
it("a new session of a conversation starts with that conversation's title", () => {
  const killed = session({ cliConversationId: 'conversation-1' })
  acceptSessionTitle(killed, 'One Word Reply Test', 'osc')
  const recreated = session()
  expect(recallConversationTitle(recreated, ['conversation-1'])).toEqual({
    title: 'One Word Reply Test',
    source: 'osc',
  })
  expect(recallConversationTitle(session(), ['another'])).toBeNull()
})

it('the title of a unified conversation is found by its conversation id too', () => {
  const killed = session({ cliConversationId: 'native-2', conversation: { id: 'unified-2' } } as Partial<PtySession>)
  acceptSessionTitle(killed, 'Renamed', 'custom')
  expect(recallConversationTitle(session({ conversation: { id: 'unified-2' } } as Partial<PtySession>), [])).toEqual({
    title: 'Renamed',
    source: 'custom',
  })
})
