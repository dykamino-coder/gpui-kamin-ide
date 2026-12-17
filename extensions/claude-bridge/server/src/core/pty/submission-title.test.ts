import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { publishSubmission, registerSubmission } from './submission-receipts'
import { acceptSessionTitle, carrySessionTitle } from './session-title'

vi.mock('./session-io', () => ({
  sendToClient: vi.fn(),
}))

const engines = ['claude', 'codex', 'antigravity']
it.each(engines.flatMap((engine) => engines.map((nextEngine) => [engine, nextEngine])))(
  '%s retains the first title on switching to %s',
  (engine, nextEngine) => {
    const session = { id: 'before', engine, sessionTitle: null } as unknown as PtySession
    registerSubmission(session, 'one', 'First request\nC:\\Temp\\attachment.txt', {
      original: { text: 'First request', attachments: [] },
    })
    publishSubmission(session, { id: 'one', state: 'sending' })
    expect(session.sessionTitle).toBe('First request')
    acceptSessionTitle(session, 'Latest request from terminal', 'osc')
    registerSubmission(session, 'two', 'Second request')
    publishSubmission(session, { id: 'two', state: 'read', committed: true })
    const next = { id: 'after', engine: nextEngine, sessionTitle: null } as unknown as PtySession
    carrySessionTitle(session, next, acceptSessionTitle)
    registerSubmission(next, 'three', 'First request of the joining engine')
    publishSubmission(next, { id: 'three', state: 'sending' })
    expect(next.sessionTitle).toBe('First request')
  },
)

it('does not name a chat after a refused or cancelled submission', () => {
  const session = { id: 'refused', sessionTitle: null } as unknown as PtySession
  registerSubmission(session, 'one', 'Refused')
  publishSubmission(session, { id: 'one', state: 'cancelled', rejected: true })
  expect(session.sessionTitle).toBeNull()
})
