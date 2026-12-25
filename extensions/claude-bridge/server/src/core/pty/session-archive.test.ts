import { beforeEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ conversation: vi.fn(), transcript: vi.fn(), warnLog: vi.fn() }))
vi.mock('../logging', () => ({ warnLog: calls.warnLog }))
vi.mock('../conversation/segment-restore', () => ({ archiveConversation: calls.conversation }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: calls.transcript }))
import { archiveSession } from './session-archive'
import type { PtySession } from '../types/pty'

const session = (part: object) => ({ id: 's1', settingsDir: '/settings', ...part }) as PtySession

beforeEach(() => void Object.values(calls).forEach((call) => call.mockReset()))

it('copies the shared conversation, or the transcript of a chat that has none', async () => {
  const conversation = { id: 'c1', dir: '/c1' }
  await archiveSession(session({ conversation, cliConversationId: 'n1' }))
  expect(calls.conversation).toHaveBeenCalledWith(conversation)
  expect(calls.transcript).not.toHaveBeenCalled()
  await archiveSession(session({ cliConversationId: 'n1' }))
  expect(calls.transcript).toHaveBeenCalledWith('/settings', 'n1')
})

it('logs a failed copy and lets the stop continue', async () => {
  calls.conversation.mockRejectedValue(new Error('disk full'))
  await expect(archiveSession(session({ conversation: { id: 'c1', dir: '/c1' } }))).resolves.toBeUndefined()
  expect(calls.warnLog).toHaveBeenCalledWith('Archiving the transcript failed', {
    sessionId: 's1',
    error: 'Error: disk full',
  })
})
