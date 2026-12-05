import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as conversation from '../conversation/conversation'
import type { PtySession } from '../pty/types'
import {
  clearHookNotices,
  flushHookNotices,
  hookNoticeEntries,
  queueHookNotices,
  queueSessionEndNotice,
} from './hook-notices'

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

  it.each(['success', 'error', 'unacknowledged'])(
    'persists %s without a socket and keeps one receipt on replay',
    (outcome) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-receipt-'))
      const file = path.join(dir, 'conversation.jsonl')
      const locate = vi.spyOn(conversation, 'unifiedLogPath').mockReturnValue(file)
      try {
        const session = { id, conversation: { id: 'conversation', dir } } as PtySession
        queueSessionEndNotice(id, outcome)
        flushHookNotices(session)
        const send = vi.fn()
        session.ws = { readyState: 1, bufferedAmount: 0, send } as unknown as PtySession['ws']
        flushHookNotices(session)
        flushHookNotices(session)
        clearHookNotices(id)
        const saved = fs
          .readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        expect(saved).toHaveLength(1)
        expect(saved[0]).toMatchObject({ type: 'system', content: `SessionEnd: ${outcome}.` })
        expect(send).toHaveBeenCalledTimes(1)
        expect(JSON.parse(send.mock.calls[0]![0]).entries[0].uuid).toBe(saved[0].uuid)
      } finally {
        locate.mockRestore()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
