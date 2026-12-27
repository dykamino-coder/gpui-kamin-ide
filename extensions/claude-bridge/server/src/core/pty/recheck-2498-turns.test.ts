import 'reflect-metadata'
import { it, expect } from 'vitest'
import { latestTurnMessage, registerSubmission, publishSubmission, recordSubmissionRow } from './submission-receipts'
function setup() {
  const s = { id: 'turn', engine: 'claude', ws: { readyState: 3 } } as unknown as import('../types/pty').PtySession
  for (const id of ['A', 'B', 'C']) registerSubmission(s, id, id)
  const send = (id: string, state: string, extras = {}) => {
    if (state === 'read') recordSubmissionRow(s, id, 'row-' + id)
    publishSubmission(s, { id, text: id, state, createdAt: 1, ...extras } as Parameters<typeof publishSubmission>[1])
  }
  return { s, send }
}
it('A C B and a replay of C', () => {
  const { s, send } = setup()
  send('A', 'read')
  send('C', 'read', { cutIn: true })
  send('B', 'read')
  send('C', 'read', { cutIn: true })
  expect(latestTurnMessage(s)?.text).toBe('B')
})
it.each([true, false])('late transcript of a previous unresolved delivery, cutIn=%s', (cutIn) => {
  const { s, send } = setup()
  send('A', 'read')
  send('C', 'sending', { cutIn })
  send('C', 'uncertain', { cutIn })
  send('B', 'read')
  expect(latestTurnMessage(s)).toBeUndefined()
  // The old queue item is still awaiting its transcript row, and settles late.
  send('C', 'read', { cutIn })
  const retry = latestTurnMessage(s)
  expect(retry).toBeUndefined()
  registerSubmission(s, 'D', 'D')
  send('D', 'read')
  send('C', 'read', { cutIn })
  expect(latestTurnMessage(s)?.text).toBe('D')
})
it('a repeated receipt with a new prompt UUID does not silently retarget a confirmed retry', () => {
  const { s } = setup()
  for (const uuid of ['first', 'conflict'])
    publishSubmission(s, { id: 'A', text: 'A', state: 'read', uuid, committed: true } as Parameters<
      typeof publishSubmission
    >[1])
  const retry = latestTurnMessage(s)
  expect(retry).toBeUndefined()
})
it('does not attach a follow-up to another turn while the row is still pending', () => {
  const { s, send } = setup()
  send('A', 'read')
  send('C', 'sending', { cutIn: true })
  send('B', 'read')
  send('C', 'read', { cutIn: true })
  expect(latestTurnMessage(s)).toBeUndefined()
  registerSubmission(s, 'D', 'D')
  send('D', 'read')
  expect(latestTurnMessage(s)?.text).toBe('D')
})
