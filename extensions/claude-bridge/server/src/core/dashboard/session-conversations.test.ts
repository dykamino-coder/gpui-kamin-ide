import { expect, it } from 'vitest'
import { buildDashboardInit } from '../server/dashboard-feed'
import { sessionConversationFields } from './session-conversations'
import type { PtySession } from '../types/pty'

it('exposes logical conversation identity, duplicate peers and the live title', async () => {
  const a = {
    id: 'a',
    tokenId: 't',
    state: 'running',
    conversation: { id: 'logical' },
    cliConversationId: 'native',
    createdAt: new Date(0),
    lastActivityAt: new Date(0),
    sessionTitle: 'Matrix',
  } as PtySession
  const b = { ...a, id: 'b', conversation: undefined, cliConversationId: 'native' } as PtySession
  const foreign = { ...b, id: 'foreign', tokenId: 'other' }
  const exited = { ...b, id: 'exited', state: 'exited' } as PtySession
  const all = [a, b, foreign, exited]
  expect(sessionConversationFields(a, all)).toEqual({ conversationId: 'logical', duplicateSessionIds: ['b'] })
  await buildDashboardInit({ sessions: () => all, persisted: async () => new Map() }, (snapshot) => {
    expect(snapshot.data.ptySessions[0]).toMatchObject({
      id: 'a',
      sessionTitle: 'Matrix',
      conversationId: 'logical',
      duplicateSessionIds: ['b'],
    })
  })
})

