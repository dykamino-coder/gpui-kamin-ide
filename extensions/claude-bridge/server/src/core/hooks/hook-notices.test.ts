import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../pty/types'
import { clearHookNotices, flushHookNotices, hookNoticeEntries, queueHookNotices } from './hook-notices'

const id = 'hook-notice-test'
const notice = {
  event: 'Notification' as const,
  source: { kind: 'user' as const, client: true as const },
  handler: { type: 'command' as const, command: 'echo test' },
  reason: 'event is unavailable',
}
afterEach(() => clearHookNotices(id))

describe('session-local hook service notices', () => {
  it('keeps one stable, visible entry through registration refresh and replay', () => {
    const send = vi.fn()
    const session = { id, ws: { readyState: 1, bufferedAmount: 0, send } } as unknown as PtySession
    queueHookNotices(id, 'antigravity', [notice, notice])
    const [entry] = hookNoticeEntries(id)
    expect(entry).toMatchObject({ type: 'system', content: expect.stringContaining('Notification (user)') })
    flushHookNotices(session)
    queueHookNotices(id, 'antigravity', [notice])
    flushHookNotices(session)
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(send.mock.calls[0]![0]).entries).toEqual([entry])
    expect(hookNoticeEntries(id)).toEqual([entry])
  })

  it.each(['missing', 'closed', 'congested'] as const)(
    'retries a %s socket instead of silently acknowledging',
    (state) => {
      const send = vi.fn()
      const ws = { readyState: state === 'closed' ? 3 : 1, bufferedAmount: state === 'congested' ? 1e9 : 0, send }
      const session = { id, ws: state === 'missing' ? undefined : ws } as unknown as PtySession
      queueHookNotices(id, 'codex', [notice])
      flushHookNotices(session)
      expect(send).not.toHaveBeenCalled()
      ws.readyState = 1
      ws.bufferedAmount = 0
      session.ws = ws as unknown as PtySession['ws']
      flushHookNotices(session)
      expect(send).toHaveBeenCalledTimes(1)
    },
  )

  it('releases notices when the session ends', () => {
    queueHookNotices(id, 'claude', [notice])
    clearHookNotices(id)
    expect(hookNoticeEntries(id)).toEqual([])
  })
})
