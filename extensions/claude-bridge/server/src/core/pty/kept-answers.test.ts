// Side questions have no row in any transcript: their answers outlive the
// session by going over to the next one of the same conversation.
import type { WebSocket } from 'ws'
import { expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import { declareConversationIdentity } from './session-conversation-identity'
import { keepLeftWindow, publishOpeningWindow } from './sleep-window'
import { publishSubmission, replaySubmissionReceipts } from './submission-receipts'

let next = 0
interface Frame {
  id?: string
  known?: string[]
  localResponse?: string
  afterMessage?: string
  left?: boolean
}
function client() {
  const frames: Frame[] = []
  const ws = { readyState: 1, bufferedAmount: 0, send: (text: string) => void frames.push(JSON.parse(text)) }
  return { frames, ws: ws as unknown as WebSocket, of: (id: string) => frames.filter((f) => f.id === id).at(-1) }
}
const resumed = (tokenId: string, conversationId: string, ws: WebSocket) =>
  ({
    id: `s${next++}`,
    tokenId,
    state: 'running',
    engine: 'claude',
    ws,
    launchConfig: { resumeConversationId: conversationId },
  }) as unknown as PtySession
const answer = { id: 'side', text: '/btw why', state: 'read', committed: true, cancelable: false } as const

it('tells a side question with its answer after every restart of the program, not only the first', () => {
  const token = `t${next++}`
  publishSubmission(resumed(token, 'X', client().ws), { ...answer, localResponse: 'because', afterMessage: 'long' })
  for (let run = 0; run < 3; run++) {
    const { ws, frames, of } = client()
    publishOpeningWindow(ws, { tokenId: token, sessionId: 's', names: ['X'], asleep: false })
    expect(of('side')).toMatchObject({ localResponse: 'because', afterMessage: 'long' })
    expect(frames[0]?.known).toEqual(['side'])
    keepLeftWindow(resumed(token, 'X', ws), false)()
  }
  const other = client()
  publishOpeningWindow(other.ws, { tokenId: token, sessionId: 's', names: ['Y'], asleep: false })
  expect(other.of('side')).toBeUndefined()
})

it('lets the next session take it along, and end it when the chat leaves the conversation', () => {
  const token = `t${next++}`
  publishSubmission(resumed(token, 'X', client().ws), { ...answer, localResponse: 'because' })
  const { ws, of } = client()
  const session = resumed(token, 'X', ws)
  declareConversationIdentity(session, 'X')
  replaySubmissionReceipts(session)
  expect(of('side')).toMatchObject({ localResponse: 'because' })
  declareConversationIdentity(session, 'Z', undefined, false)
  expect(of('side')).toMatchObject({ state: 'cancelled', left: true })
  for (const name of ['X', 'Z']) {
    const later = client()
    publishOpeningWindow(later.ws, { tokenId: token, sessionId: 's', names: [name], asleep: false })
    expect(later.of('side')).toBeUndefined()
  }
})
