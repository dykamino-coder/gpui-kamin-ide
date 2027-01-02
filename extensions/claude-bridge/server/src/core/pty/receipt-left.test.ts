import { expect, it, vi } from 'vitest'
import type { SubmissionState } from '@kamin/bridge-submissions'
import type { PtySession } from '../types/pty'
import { declareConversationIdentity } from './session-conversation-identity'
import { publishSubmission, replaySubmissionReceipts } from './submission-receipts'

interface Frame {
  type: string
  id?: string
  state?: string
  left?: boolean
}
vi.mock('./session-io', () => ({
  sendToClient: (ws: { send: (frame: unknown) => void }, frame: unknown) => ws.send(frame),
}))

function chat() {
  const frames: Frame[] = []
  const session = { id: 's', engine: 'claude', ws: { send: (f: Frame) => frames.push(f) } } as unknown as PtySession
  const tell = (id: string, text: string, state: SubmissionState, extra = {}) =>
    publishSubmission(session, { id, text, state, ...extra })
  const last = (id: string) => frames.filter((f) => f.type === 'session:submission' && f.id === id).at(-1)
  return { session, frames, tell, last }
}
const over = { committed: true }

it('takes all that was asked along with the conversation the chat leaves', () => {
  const { session, frames, tell, last } = chat()
  declareConversationIdentity(session, 'old')
  tell('side', '/btw what is this', 'read', { ...over, localResponse: 'a file' })
  tell('asking', '/btw and this', 'sending', { localResponse: '' })
  tell('command', '/cost', 'fallback', over)
  tell('message', 'hello', 'read', { uuid: 'row' })
  tell('refused', 'too long', 'cancelled', { rejected: true })
  tell('doubt', 'did it arrive', 'uncertain')
  tell('clear', '/clear', 'fallback')
  tell('next', 'for the new chat', 'queued')
  declareConversationIdentity(session, 'new', undefined, false)

  for (const id of ['side', 'asking', 'command', 'message'])
    expect(last(id)).toMatchObject({ state: 'cancelled', left: true })
  for (const id of ['refused', 'doubt', 'clear', 'next']) expect(last(id)?.left).toBeUndefined()
  // The answer of the old chat comes late, or a client returns: it stays gone.
  tell('asking', '/btw and this', 'read', { ...over, localResponse: 'late' })
  expect(last('asking')).toMatchObject({ state: 'cancelled', left: true })
  frames.length = 0
  replaySubmissionReceipts(session)
  expect(last('side')).toMatchObject({ state: 'cancelled', left: true })
  expect(last('next')).toMatchObject({ state: 'queued' })
})

it('keeps them when the same conversation goes on in a new file, as after a compaction', () => {
  const { session, tell, last } = chat()
  declareConversationIdentity(session, 'old')
  tell('side', '/btw what is this', 'read', { ...over, localResponse: 'a file' })
  declareConversationIdentity(session, 'compacted')
  expect(last('side')).toMatchObject({ state: 'read' })
})
