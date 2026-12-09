import { expect, it } from 'vitest'
import type { PtySession } from './types'
import { acceptSessionTitle, recallConversationTitle } from './session-title'

const session = (over: Partial<PtySession> = {}) => ({ sessionTitle: null, ...over }) as unknown as PtySession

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
