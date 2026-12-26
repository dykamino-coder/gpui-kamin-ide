import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as conversation from '../conversation/conversation-ref'
import { UnifiedLog } from '../conversation/unified-log'
import type { PtySession } from '../types/pty'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { CLI_HOOK_EVENTS } from './types'
import {
  clearHookNotices,
  continueHookNotices,
  flushHookNotices,
  hookNoticeEntries,
  HOOK_SUMMARY_SUBTYPE,
  queueConfigurationNotice,
  abandonHookSummary,
  holdHookSummary,
  queueHookNotices,
  queueSessionEndItem,
  releaseHookSummary,
} from './hook-notices'
import { selectEngineHooks } from './hook-capabilities'
import type { RegisteredHook } from './types'

const id = 'hook-notice-test'
const notice = {
  event: 'Notification' as const,
  source: { kind: 'user' as const, client: true as const },
  handler: { type: 'command' as const, command: 'echo test' },
  reason: 'event is unavailable',
}
afterEach(() => {
  clearHookNotices(id)
  clearHookNotices('second')
  UnifiedLog.resetForTests()
})

function socket() {
  const send = vi.fn()
  return { send, ws: { readyState: 1, bufferedAmount: 0, send } as unknown as PtySession['ws'] }
}
function sent(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls.flatMap((call) => JSON.parse(call[0]).entries)
}
/** Every CLI event declared once by the user and once by a plugin. */
function everyEvent() {
  const settings = Object.fromEntries(
    CLI_HOOK_EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', command: `echo ${event}` }] }]]),
  )
  return settings
}

function withLog(run: (dir: string, file: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-notice-'))
  const file = path.join(dir, 'conversation.jsonl')
  const locate = vi.spyOn(conversation, 'unifiedLogPath').mockReturnValue(file)
  try {
    run(dir, file)
  } finally {
    locate.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const rows = (file: string) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

describe('one collapsed notice per engine start', () => {
  it.each(['claude', 'codex', 'antigravity'] as AgentEngineId[])(
    '%s: every unavailable declaration is one item of a single entry',
    (engine) => {
      const selected = selectEngineHooks(engine, everyEvent(), { kind: 'user', client: true })
      queueHookNotices(id, engine, selected.notices)
      queueConfigurationNotice({ id }, 'commands/broken.md', new Error('unreadable'))
      const { send, ws } = socket()
      flushHookNotices({ id, ws } as PtySession)
      flushHookNotices({ id, ws } as PtySession)
      const entries = sent(send)
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({ type: 'system', subtype: HOOK_SUMMARY_SUBTYPE, engine })
      expect(entries[0].hookSummary).toHaveLength(selected.notices.length + 1)
      for (const item of entries[0].hookSummary) expect(item.reason).not.toMatch(/native callback|cannot observe/)
    },
  )

  it('a switch back and forth with the same set never repeats the entry', () =>
    withLog((dir, file) => {
      const convo = { id: 'conversation', dir }
      for (const [index, sessionId] of [id, 'second', id].entries()) {
        clearHookNotices(sessionId)
        queueHookNotices(sessionId, 'codex', [notice])
        const { send, ws } = socket()
        flushHookNotices({ id: sessionId, ws, conversation: convo } as PtySession)
        expect(sent(send)).toHaveLength(index === 0 ? 1 : 0)
      }
      expect(rows(file).filter((row) => row.subtype === HOOK_SUMMARY_SUBTYPE)).toHaveLength(1)
      // A changed set is new information: one more entry.
      queueHookNotices('second', 'codex', [notice, { ...notice, event: 'TeammateIdle' as const }])
      flushHookNotices({ id: 'second', ...socket(), conversation: convo } as unknown as PtySession)
      expect(rows(file).filter((row) => row.subtype === HOOK_SUMMARY_SUBTYPE)).toHaveLength(2)
    }))

  it('belongs to the conversation: replay does not add a second copy after it is stored', () =>
    withLog((dir) => {
      queueHookNotices(id, 'antigravity', [notice])
      flushHookNotices({ id, conversation: { id: 'conversation', dir } } as PtySession)
      expect(hookNoticeEntries(id)).toEqual([])
    }))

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

  it('waits for a long log to be read instead of holding the server', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-notice-'))
    const file = path.join(dir, 'conversation.jsonl')
    const locate = vi.spyOn(conversation, 'unifiedLogPath').mockReturnValue(file)
    const old = JSON.stringify({ type: 'user', uuid: 'old', message: { role: 'user', content: 'x'.repeat(1e5) } })
    fs.writeFileSync(file, Array.from({ length: 40 }, (_, i) => old.replace('"old"', `"old-${i}"`) + '\n').join(''))
    try {
      queueHookNotices(id, 'codex', [notice])
      const { send, ws } = socket()
      const session = { id, ws, conversation: { id: 'conversation', dir } } as PtySession
      flushHookNotices(session)
      flushHookNotices(session)
      expect(rows(file)).toHaveLength(40)
      expect(hookNoticeEntries(id)).toHaveLength(1)
      await vi.waitFor(() => expect(sent(send)).toHaveLength(1))
      expect(rows(file).at(-1)).toMatchObject({ subtype: HOOK_SUMMARY_SUBTYPE })
      expect(rows(file)).toHaveLength(41)
    } finally {
      UnifiedLog.resetForTests()
      locate.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a chat without a log replays its notice with a stable UUID', () => {
    queueHookNotices(id, 'claude', [notice])
    const first = hookNoticeEntries(id)
    queueHookNotices(id, 'claude', [notice])
    expect(hookNoticeEntries(id)).toEqual(first)
    clearHookNotices(id)
    expect(hookNoticeEntries(id)).toEqual([])
  })
})

const endHook = {
  id: 'end-1',
  sessionId: id,
  event: 'SessionEnd',
  handler: { type: 'command', command: 'notify' },
  source: { kind: 'user' },
  effectiveHost: 'local',
} as unknown as RegisteredHook

it('an abandoned switch reports nothing of the target that never took over', () =>
  withLog((dir, file) => {
    const session = { id, conversation: { id: 'conversation', dir } } as PtySession
    holdHookSummary(id)
    queueHookNotices(id, 'codex', [notice])
    abandonHookSummary(id)
    flushHookNotices(session)
    expect(rows(file)).toEqual([])
  }))

describe('SessionEnd outcome', () => {
  it('persists without a socket and keeps one receipt on replay', () =>
    withLog((dir, file) => {
      const session = { id, conversation: { id: 'conversation', dir } } as PtySession
      queueSessionEndItem(id, 'claude', endHook, 'did not run')
      flushHookNotices(session)
      const { send, ws } = socket()
      session.ws = ws
      flushHookNotices(session)
      flushHookNotices(session)
      expect(rows(file)).toHaveLength(1)
      expect(rows(file)[0]).toMatchObject({ subtype: HOOK_SUMMARY_SUBTYPE, hookSummary: [{ kind: 'session-end' }] })
      // Stored before delivery: the history replay carries it, not a second send.
      expect(send).not.toHaveBeenCalled()
    }))

  it('a failed write is retried and stored exactly once', () =>
    withLog((dir, file) => {
      const session = { id, conversation: { id: 'conversation', dir } } as PtySession
      queueSessionEndItem(id, 'claude', endHook, 'failed (exit 1)')
      const write = vi.spyOn(fs, 'appendFileSync').mockImplementationOnce(() => {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
      })
      try {
        flushHookNotices(session)
        expect(hookNoticeEntries(id)).toHaveLength(1)
        flushHookNotices(session)
      } finally {
        write.mockRestore()
      }
      expect(rows(file)).toHaveLength(1)
      expect(hookNoticeEntries(id)).toEqual([])
    }))

  it.each(['claude', 'codex', 'antigravity'] as AgentEngineId[])(
    'a switch to %s is ONE entry: the joining set and the leaving SessionEnd, after the switch marker',
    (engine) =>
      withLog((dir, file) => {
        const session = { id, conversation: { id: 'conversation', dir } } as PtySession
        // The start before the switch is already stored.
        queueHookNotices(id, 'claude', [notice])
        flushHookNotices(session)
        holdHookSummary(id)
        queueHookNotices(id, engine, [{ ...notice, event: 'TeammateIdle' as const }])
        flushHookNotices(session)
        expect(rows(file)).toHaveLength(1)
        UnifiedLog.of(file).append([{ type: 'system', subtype: 'engine_switch', uuid: 'marker' } as never])
        queueSessionEndItem(id, 'claude', endHook, 'did not run')
        flushHookNotices(session)
        releaseHookSummary(id)
        flushHookNotices(session)
        flushHookNotices(session)
        const stored = rows(file)
        expect(stored.map((row) => row.uuid === 'marker' || row.subtype)).toEqual([
          HOOK_SUMMARY_SUBTYPE,
          true,
          HOOK_SUMMARY_SUBTYPE,
        ])
        expect(stored[2]).toMatchObject({ engine })
        expect(stored[2].hookSummary.map((item: { kind: string }) => item.kind).sort()).toEqual(['hook', 'session-end'])
        expect(stored.filter((row) => row.type === 'system' && !row.subtype)).toEqual([])
      }),
  )

  it.each([
    ['claude', 'codex'],
    ['codex', 'antigravity'],
    ['antigravity', 'claude'],
  ] as [AgentEngineId, AgentEngineId][])(
    'a switch from %s to %s: the joining session (its own id) reports below the switch marker',
    (from, to) =>
      withLog((dir, file) => {
        const conversationRef = { id: 'conversation', dir }
        const old = { id, conversation: conversationRef } as PtySession
        const joining = { id: 'second', conversation: conversationRef } as PtySession
        holdHookSummary(old.id)
        // createSession of the joining engine, before its engine queues anything.
        continueHookNotices(joining.id, old.id)
        queueHookNotices(joining.id, to, [{ ...notice, event: 'TeammateIdle' as const }])
        flushHookNotices(joining)
        expect(rows(file)).toEqual([])
        UnifiedLog.of(file).append([{ type: 'system', subtype: 'engine_switch', uuid: 'marker' } as never])
        queueSessionEndItem(old.id, from, endHook, 'did not run')
        releaseHookSummary(old.id)
        flushHookNotices(old)
        clearHookNotices(old.id)
        flushHookNotices(joining)
        const stored = rows(file)
        expect(stored.map((row) => row.uuid === 'marker' || row.subtype)).toEqual([true, HOOK_SUMMARY_SUBTYPE])
        expect(stored[1]).toMatchObject({ engine: to })
        expect(stored[1].hookSummary.map((item: { kind: string }) => item.kind).sort()).toEqual(['hook', 'session-end'])
        // The chat keeps its notices with the session that continues it.
        queueHookNotices(joining.id, to, [{ ...notice, event: 'TeammateIdle' as const }])
        expect(hookNoticeEntries(joining.id)).toEqual([])
      }),
  )
})
