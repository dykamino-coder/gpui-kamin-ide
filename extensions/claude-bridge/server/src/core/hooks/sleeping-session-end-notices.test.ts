import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as conversation from '../conversation/conversation-ref'
import { UnifiedLog } from '../conversation/unified-log'
import type { PtySession } from '../types/pty'
import { runtimeCounterValues } from '../utils/runtime-counters'
import { closeConversationIdentity, declareConversationIdentity } from '../pty/session-conversation-identity'
import { clearHookNotices, continueHookNotices, hookNoticeEntries, queueConfigurationNotice } from './hook-notices'
import { clearSession, registerSessionHooks } from './registry'
import { captureSleepingSessionEnd } from './sleeping-session-end'

vi.mock('./dispatcher', () => ({
  dispatchHook: vi.fn(async () => ({
    stdout: '',
    stderr: 'failed cleanup',
    exitCode: 1,
    outcome: 'error',
    durationMs: 0,
  })),
  cancelSessionLocalExecs: vi.fn(),
}))

const ids = new Set<string>()
afterEach(() => {
  for (const id of ids) {
    clearSession(id)
    clearHookNotices(id)
  }
  ids.clear()
  UnifiedLog.resetForTests()
  vi.restoreAllMocks()
})

describe('sleeping SessionEnd failure notice ownership', () => {
  function sleeping(id: string) {
    ids.add(id)
    registerSessionHooks(
      id,
      { SessionEnd: [{ hooks: [{ type: 'command', command: 'false', host: 'local' }] }] },
      { kind: 'user', client: true },
    )
    return {
      id,
      engine: 'claude',
      cwd: '/work',
      tokenId: 'token',
      cliConversationId: id,
      state: 'exited',
      ws: null,
    } as unknown as PtySession
  }

  it('delivers the captured identity after PTY identity teardown, once only', async () => {
    const baseline = runtimeCounterValues().hookNoticeSessions ?? 0
    const session = sleeping('identity-notice')
    declareConversationIdentity(session, 'native-conversation')
    const send = vi.fn()
    const ws = { readyState: 1, bufferedAmount: 0, send } as unknown as PtySession['ws']
    const end = captureSleepingSessionEnd(session, () => ws)
    closeConversationIdentity(session)
    clearSession(session.id)
    await end.run('close')
    await end.run('close')
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(send.mock.calls[0]![0])).toMatchObject({
      type: 'jsonl:entries',
      sessionId: session.id,
      conversationId: 'native-conversation',
      revision: 1,
      entries: [expect.objectContaining({ subtype: 'hook_summary' })],
    })
    expect(runtimeCounterValues().hookNoticeSessions ?? 0).toBe(baseline)
  })

  it('leaves a continuing engine in ownership of its shared notices', async () => {
    const baseline = runtimeCounterValues().hookNoticeSessions ?? 0
    const session = sleeping('leaving-notice')
    const end = captureSleepingSessionEnd(session, () => null)
    clearSession(session.id)
    const closing = end.run('close')
    ids.add('joining-notice')
    continueHookNotices('joining-notice', session.id)
    queueConfigurationNotice({ id: 'joining-notice' }, 'user', 'joining declaration')
    await closing
    expect(runtimeCounterValues().hookNoticeSessions ?? 0).toBe(baseline + 1)
    const summary = hookNoticeEntries('joining-notice')[0]
    expect(summary).toMatchObject({
      hookSummary: expect.arrayContaining([
        expect.objectContaining({ kind: 'session-end' }),
        expect.objectContaining({ kind: 'component', reason: 'joining declaration' }),
      ]),
    })
    clearHookNotices('joining-notice')
    expect(runtimeCounterValues().hookNoticeSessions ?? 0).toBe(baseline)
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s persists failures and releases notices after 20 sleeping closes',
    async (engine) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-end-notices-'))
      const file = path.join(dir, 'conversation.jsonl')
      vi.spyOn(conversation, 'unifiedLogPath').mockReturnValue(file)
      const baseline = runtimeCounterValues().hookNoticeSessions ?? 0
      const afterClose: number[] = []
      try {
        for (let cycle = 0; cycle < 20; cycle++) {
          const id = `${engine}-notice-${cycle}`
          ids.add(id)
          const hooks = registerSessionHooks(
            id,
            { SessionEnd: [{ hooks: [{ type: 'command', command: 'false', host: 'local' }] }] },
            { kind: 'user', client: true },
          )
          for (const hook of hooks.values()) {
            if (engine === 'codex') hook.codexToolHook = true
            if (engine === 'antigravity') hook.antigravityHook = true
          }
          const session = {
            id,
            engine,
            cwd: dir,
            tokenId: 'token',
            cliConversationId: id,
            conversation: { id, dir },
          } as PtySession
          const end = captureSleepingSessionEnd(session, () => null)
          clearSession(id)
          clearHookNotices(id) // Hibernation has already completed normal teardown.
          await end.run('close')
          afterClose.push((runtimeCounterValues().hookNoticeSessions ?? 0) - baseline)
        }
        expect(afterClose).toEqual(Array(20).fill(0))
        const rows = fs
          .readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        expect(rows).toHaveLength(20)
        expect(new Set(rows.map((row) => row.uuid)).size).toBe(20)
        for (const row of rows) {
          expect(row.hookSummary).toEqual([
            expect.objectContaining({ kind: 'session-end', engine, reason: expect.stringContaining('failed cleanup') }),
          ])
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
