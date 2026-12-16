import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { WebSocket as WS } from 'ws'

// Every hold a switch takes is released by the switch that took it: a second
// switch of the same chat that is refused must not keep the conversation's
// background sync paused (conversation-sync.ts counts the holds).
const sync = vi.hoisted(() => ({ taken: 0, released: 0 }))
vi.mock('./conversation-sync', async (original) => ({
  ...(await original<typeof import('./conversation-sync')>()),
  holdConversationSync: () => {
    sync.taken++
    return () => sync.released++
  },
}))
vi.mock('../conversation/manifest', async (original) => ({
  ...(await original<typeof import('../conversation/manifest')>()),
  loadManifest: () => ({ id: 'conversation', dir: 'conversation-dir', segments: [], active: 0 }),
}))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('a concurrent switch of one chat is refused without leaving a sync hold behind', async () => {
  const { sessions, switchSessionEngine } = await import('./session-core')
  const { holdConversationIdentity } = await import('./session-conversation-identity')
  const ws = { send: vi.fn(), readyState: 1 } as unknown as WS
  const chat = {
    id: 'chat',
    engine: 'claude',
    state: 'running',
    ws,
    cwd: '',
    conversation: { id: 'conversation', dir: 'conversation-dir' },
  } as unknown as PtySession
  sessions.set(chat.id, chat)
  // The first switch of this chat is in flight and holds its publication.
  const first = holdConversationIdentity(chat)
  try {
    await expect(switchSessionEngine(chat.id, { engine: 'codex', model: null }, ws, 'user', 'token')).rejects.toThrow(
      'A switch is already publishing this session',
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sync.released).toBe(sync.taken)
  } finally {
    first.finish(null)
    sessions.delete(chat.id)
  }
})
