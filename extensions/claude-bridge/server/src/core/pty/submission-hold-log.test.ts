import { afterEach, expect, it, vi } from 'vitest'
import { logSubmissionHold, observeSubmissionSurface } from './submission-hold-log'
import type { PtySession } from '../types/pty'

afterEach(() => vi.restoreAllMocks())

it('journals the hold reason and detector facts without draft contents', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const session = { id: 'session', engine: 'antigravity' } as PtySession
  const surface = {
    kind: 'composer',
    complete: true,
    revision: 17,
    draft: 'private draft',
    panel: 0,
    returned: 0,
  } as const
  expect(observeSubmissionSurface(session, surface)).toBe(surface)
  const reason = 'Waiting: prompt has not come back yet.'
  expect(logSubmissionHold(session, 'queued', reason, 100)).toBe(reason)
  const facts = JSON.parse(warn.mock.calls[0]![1])
  expect(facts).toMatchObject({
    sessionId: 'session',
    engine: 'antigravity',
    submissionId: 'queued',
    reason,
    handOffAt: 100,
    surface: { kind: 'composer', complete: true, revision: 17, draftLength: 13 },
  })
  expect(JSON.stringify(facts)).not.toContain('private draft')
})
