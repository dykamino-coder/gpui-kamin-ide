import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { acceptSessionTitle, getSessionTitleState } from './session-title'

const h = vi.hoisted(() => ({ create: vi.fn(), publish: vi.fn() }))
vi.mock('./session-manager', () => ({
  createSession: h.create,
  findSessionByConversation: () => undefined,
}))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({}) }))
vi.mock('./claude-permissions', () => ({ flushedPristineTranscript: () => false }))
vi.mock('./session-io', async () => {
  const { acceptSessionTitle } = await import('./session-title')
  return {
    publishSessionTitle: (session: PtySession, title: string, source: Parameters<typeof acceptSessionTitle>[2]) => {
      h.publish(session, title, source)
      acceptSessionTitle(session, title, source)
    },
  }
})
const { sleepingChat, wakeConversationSession } = await import('./session-wake')

beforeEach(() => vi.clearAllMocks())

for (const engine of ['claude', 'codex', 'antigravity'] as const) {
  for (const source of ['ai', 'custom'] as const) {
    it(`${engine}: sleep/wake preserves the ${source} title before a native conversation id exists`, async () => {
      const old = { id: 'old', tokenId: 'token', engine, settingsDir: '/synthetic' } as PtySession
      acceptSessionTitle(old, 'Saved chat title', source)
      // No conversation key exists to recover this title from the bounded cache.
      const sleeping = sleepingChat(old)
      const replacement = { ...old, id: 'replacement', sessionTitle: null } as PtySession
      h.create.mockResolvedValueOnce(replacement)
      const result = await wakeConversationSession({} as any, 'tester', sleeping, 80, 24)
      expect(result).toEqual({ session: replacement, reused: false })
      expect(getSessionTitleState(replacement)).toEqual({ title: 'Saved chat title', source })
      expect(h.publish).toHaveBeenCalledWith(replacement, 'Saved chat title', source)
      acceptSessionTitle(replacement, 'Later prompt', 'prompt')
      expect(replacement.sessionTitle).toBe('Saved chat title')
      expect(h.create).toHaveBeenCalledTimes(1)
    })
  }
}
