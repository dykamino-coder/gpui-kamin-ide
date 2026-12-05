// Route-level half of the teardown window: which relay calls an exiting
// session still answers, and what closes the window.
import 'reflect-metadata'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./dispatcher', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dispatcher')>()),
  dispatchHook: vi.fn(async () => ({
    stdout: '',
    stderr: '',
    exitCode: 0,
    outcome: 'success' as const,
    durationMs: 1,
  })),
}))

import { destroySession, finalizeSessionTeardown, sendMcpCall, sessions } from '../pty/session-core'
import { handleMcpResponse, pendingMcpCalls, rejectAllPending } from '../pty/session-mcp-call'
import type { PtySession } from '../types/pty'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { dispatchHook } from './dispatcher'
import {
  completeSessionEnd,
  forgetSessionHooks,
  rememberSessionHooks,
  sessionClosing,
  startBridgeSessionEnd,
} from './session-end'
import { clearHookNotices } from './hook-notices'
import { createHooksRoutes } from './routes'
import type { HookSettings } from './types'

const HOOKS: HookSettings = {
  SessionEnd: [{ hooks: [{ type: 'command', command: 'notify' }] }],
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }],
}

function seedSession(id: string): { session: PtySession; hookIdFor: (event: string) => string } {
  const session = {
    id,
    pty: { kill: vi.fn(), pid: 1 },
    ws: { readyState: 1, send: vi.fn() },
    userName: 'tester',
    tokenId: 'token-1',
    settingsDir: '',
    cwd: '/work',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    mcpCallCount: 0,
    inputCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    contextTokens: 0,
    totalTokens: 0,
    mcpLog: [],
    mcpInitialized: true,
    mcpLastError: null,
    mcpToken: 'mcp-secret',
    outputBuffer: [],
    outputBufferBytes: 0,
    lastResizeAt: 0,
    consoleShrunk: false,
    registeredTools: [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
    cliConversationId: null,
    childSessions: [],
  } as unknown as PtySession
  sessions.set(id, session)
  const registered = registerSessionHooks(id, HOOKS, { kind: 'user' })
  const byEvent = new Map<string, string>()
  for (const [handler, reg] of registered) {
    void handler
    byEvent.set(reg.event, reg.id)
  }
  return { session, hookIdFor: (event: string) => byEvent.get(event) ?? '' }
}

function relayRequest(id: string, event: string, hookId: string, token = 'mcp-secret'): Request {
  return new Request(`http://127.0.0.1/api/hooks/${id}/${event}/${hookId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Bridge-Hook-Relay': 'command',
    },
    body: JSON.stringify({ hook_event_name: event }),
  })
}

describe('hook relay during session teardown', () => {
  const app = createHooksRoutes()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(dispatchHook).mockClear()
  })

  afterEach(() => {
    rejectAllPending('test cleanup')
    vi.useRealTimers()
    for (const id of [...sessions.keys()]) {
      clearSession(id)
      clearHookNotices(id)
      sessions.delete(id)
    }
  })

  it('answers the exiting session own SessionEnd instead of Unknown session', async () => {
    const { hookIdFor } = seedSession('relay-end')
    destroySession('relay-end')

    const res = await app.request(relayRequest('relay-end', 'SessionEnd', hookIdFor('SessionEnd')))
    expect(res.status).toBe(200)
    expect(sessions.has('relay-end')).toBe(true)
    finalizeSessionTeardown('relay-end', 'pty-exit', 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(sessions.has('relay-end')).toBe(false)
  })

  it('refuses every other event once teardown started', async () => {
    const { hookIdFor } = seedSession('relay-refuse')
    destroySession('relay-refuse')

    const res = await app.request(relayRequest('relay-refuse', 'PreToolUse', hookIdFor('PreToolUse')))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'Session is shutting down' })
    // Refusing must not close the window — SessionEnd may still be coming.
    expect(sessions.has('relay-refuse')).toBe(true)
  })

  it('does not weaken auth for the exiting session', async () => {
    const { hookIdFor } = seedSession('relay-auth')
    destroySession('relay-auth')

    const res = await app.request(
      relayRequest('relay-auth', 'SessionEnd', hookIdFor('SessionEnd'), 'someone-elses-token'),
    )
    expect(res.status).toBe(401)
    expect(sessions.has('relay-auth')).toBe(true)
  })

  it('answers duplicate SessionEnd with the same receipt without executing twice', async () => {
    const { hookIdFor } = seedSession('relay-dup')
    const hookId = hookIdFor('SessionEnd')
    destroySession('relay-dup')

    expect((await app.request(relayRequest('relay-dup', 'SessionEnd', hookId))).status).toBe(200)
    const second = await app.request(relayRequest('relay-dup', 'SessionEnd', hookId))
    expect(second.status).toBe(200)
    expect(dispatchHook).toHaveBeenCalledTimes(1)
  })

  it('keeps a running CLI and its in-flight tool calls on SessionEnd from /clear or /resume', async () => {
    // CLI 2.1.x fires SessionEnd(reason: clear|resume) and keeps running. The
    // owner's global SessionEnd hook made this route finalize the live session,
    // so its pending Read/Bash answered `Session destroyed` (INC-2026-0093).
    const { session, hookIdFor } = seedSession('relay-live')
    const inflight = sendMcpCall('relay-live', 'Read', { file_path: '/work/file.txt' })

    const res = await app.request(relayRequest('relay-live', 'SessionEnd', hookIdFor('SessionEnd')))
    expect(res.status).toBe(200)
    expect(sessions.get('relay-live')).toBe(session)

    // The same CLI keeps calling its MCP tools; the live call still settles normally.
    const requestId = [...pendingMcpCalls.entries()].find(([, call]) => call.sessionId === 'relay-live')?.[0]
    expect(requestId).toBeDefined()
    handleMcpResponse(requestId!, 'file body')
    await expect(inflight).resolves.toBe('file body')
    const res2 = await app.request(relayRequest('relay-live', 'PreToolUse', hookIdFor('PreToolUse')))
    expect(res2.status).toBe(200)
  })

  it('stops answering after the window times out', async () => {
    const { hookIdFor } = seedSession('relay-timeout')
    const hookId = hookIdFor('SessionEnd')
    destroySession('relay-timeout')
    await vi.advanceTimersByTimeAsync(10_000)

    const res = await app.request(relayRequest('relay-timeout', 'SessionEnd', hookId))
    expect(res.status).toBe(404)
  })

  it.each(['codex', 'antigravity'] as const)(
    '%s: waits for one authenticated SessionEnd receipt before cleanup',
    async (engine) => {
      const { session } = seedSession(`bridge-end-${engine}`)
      session.engine = engine
      const hook = listSession(session.id).find((h) => h.event === 'SessionEnd')!
      hook.bridgeHook = true
      hook.codexToolHook = true
      // As antigravity-hooks.ts registers it: the instance owns only its own.
      if (engine === 'antigravity') hook.antigravityHook = true
      let acknowledge!: () => void
      vi.mocked(dispatchHook).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            acknowledge = () => resolve({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 })
          }),
      )
      destroySession(session.id)
      finalizeSessionTeardown(session.id, 'pty-exit', 0)
      finalizeSessionTeardown(session.id, 'pty-exit', 0)
      expect(sessions.get(session.id)).toBe(session)
      expect(dispatchHook).toHaveBeenCalledTimes(1)
      expect(dispatchHook).toHaveBeenCalledWith(
        session.id,
        hook.id,
        expect.objectContaining({ hook_event_name: 'SessionEnd', cwd: '/work' }),
        expect.any(Function),
        'token-1',
        { cwd: '/work' },
        { timeoutMs: 60_000 },
      )
      acknowledge()
      await vi.advanceTimersByTimeAsync(0)
      expect(sessions.has(session.id)).toBe(false)
      expect(listSession(session.id)).toEqual([])
    },
  )

  it('bounds the whole closing phase and ignores a receipt arriving after its final outcome', async () => {
    const { session } = seedSession('bridge-end-timeout')
    const hook = listSession(session.id).find((h) => h.event === 'SessionEnd')!
    hook.bridgeHook = true
    let timeout!: () => void
    vi.mocked(dispatchHook).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          timeout = () =>
            resolve({
              stdout: '',
              stderr: 'Execution deadline elapsed',
              exitCode: 124,
              outcome: 'timeout',
              durationMs: 60000,
            })
        }),
    )
    destroySession(session.id)
    finalizeSessionTeardown(session.id, 'pty-exit', 0)
    await vi.advanceTimersByTimeAsync(59999)
    expect(sessions.get(session.id)).toBe(session)
    await vi.advanceTimersByTimeAsync(1)
    await expect(sessionClosing(session).done).resolves.toBe('unacknowledged')
    timeout()
    await vi.advanceTimersByTimeAsync(0)
    await expect(sessionClosing(session).done).resolves.toBe('unacknowledged')
    expect(sessions.has(session.id)).toBe(false)
    expect(dispatchHook).toHaveBeenCalledTimes(1)
    expect(
      vi.mocked(session.ws.send).mock.calls.some(([frame]) => String(frame).includes('without an execution receipt')),
    ).toBe(true)
  })

  it('does not clean up a replacement session while the old hook receipt is pending', async () => {
    const { session } = seedSession('bridge-end-replacement')
    listSession(session.id).find((h) => h.event === 'SessionEnd')!.bridgeHook = true
    let acknowledge!: () => void
    vi.mocked(dispatchHook).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = () => resolve({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 })
        }),
    )
    destroySession(session.id)
    finalizeSessionTeardown(session.id, 'pty-exit', 0)
    const replacement = { ...session, teardown: undefined } as PtySession
    sessions.set(session.id, replacement)
    acknowledge()
    await vi.advanceTimersByTimeAsync(0)
    expect(sessions.get(session.id)).toBe(replacement)
    expect(listSession(session.id)).not.toEqual([])
  })

  it('completes immediately when there are no SessionEnd handlers', async () => {
    const { session } = seedSession('no-end-handlers')
    clearSession(session.id)
    destroySession(session.id)
    finalizeSessionTeardown(session.id, 'pty-exit', 0)
    await expect(sessionClosing(session).done).resolves.toBe('success')
    expect(dispatchHook).not.toHaveBeenCalled()
    expect(vi.mocked(session.ws.send).mock.calls.some(([frame]) => String(frame).includes('SessionEnd'))).toBe(false)
    expect(sessions.has(session.id)).toBe(false)
  })

  it('keeps the requested close reason when the CLI later exits', async () => {
    const { session } = seedSession('end-explicit-reason')
    const hook = listSession(session.id).find((h) => h.event === 'SessionEnd')!
    hook.bridgeHook = true
    hook.matcher = 'explicit_end'
    destroySession(session.id, 'explicit_end')
    finalizeSessionTeardown(session.id, 'pty-exit', 0)
    await sessionClosing(session).done
    expect(dispatchHook).toHaveBeenCalledWith(
      session.id,
      hook.id,
      expect.objectContaining({ reason: 'explicit_end' }),
      expect.any(Function),
      'token-1',
      { cwd: '/work' },
      { timeoutMs: 60_000 },
    )
  })

  it.each([
    ['acknowledged', 'timeout', 'No execution receipt was mentioned by the command', 'error'],
    ['unacknowledged', 'error', 'ordinary refusal', 'unacknowledged'],
  ] as const)(
    'classifies %s/%s by the receipt protocol, not stderr wording',
    async (receipt, outcome, stderr, expected) => {
      const { session } = seedSession(`receipt-${receipt}`)
      listSession(session.id).find((hook) => hook.event === 'SessionEnd')!.bridgeHook = true
      vi.mocked(dispatchHook).mockResolvedValueOnce({
        stdout: '',
        stderr,
        exitCode: 124,
        outcome,
        durationMs: 1,
        receipt,
      })
      await startBridgeSessionEnd(session, 'close')
      expect(completeSessionEnd(session)).toBe(expected)
      await expect(sessionClosing(session).done).resolves.toBe(expected)
    },
  )

  it.each(['close', 'hibernate', 'error', 'engine_switch', 'restart', 'pty-exit'])(
    '%s: keeps the instance receipt, reports refusal, and reads the replacement socket',
    async (reason) => {
      const { session } = seedSession(`end-${reason}`)
      const hook = listSession(session.id).find((h) => h.event === 'SessionEnd')!
      hook.bridgeHook = true
      const closing = sessionClosing(session)
      const replacement = { readyState: 1, send: vi.fn() }
      vi.mocked(dispatchHook).mockImplementationOnce(async (_id, _hook, _input, readSocket) => {
        expect(typeof readSocket === 'function' ? readSocket() : readSocket).toBe(replacement)
        return { stdout: '', stderr: 'Command refused', exitCode: 2, outcome: 'error', durationMs: 1 }
      })
      session.ws = replacement as unknown as PtySession['ws']
      const delivery = startBridgeSessionEnd(session, reason)
      expect(startBridgeSessionEnd(session, reason)).toBe(delivery)
      await delivery
      expect(completeSessionEnd(session)).toBe('error')
      await expect(closing.done).resolves.toBe('error')
      expect(dispatchHook).toHaveBeenCalledTimes(1)
      expect(replacement.send.mock.calls.some(([frame]) => String(frame).includes('Command refused'))).toBe(true)
    },
  )

  /** Every chat row a session delivered: summaries and standalone lines. */
  const chatRows = (session: PtySession) =>
    vi
      .mocked(session.ws.send)
      .mock.calls.map(([frame]) => JSON.parse(String(frame)))
      .filter((m) => m.type === 'jsonl:entries')
      .flatMap((m) => m.entries)
  const bridgeObserver = (id: string) =>
    [
      ...registerSessionHooks(
        id,
        { SessionEnd: [{ hooks: [{ type: 'command', command: ':' }] }] },
        { kind: 'bridge' },
      ).values(),
    ][0]

  it('a Bridge-internal SessionEnd observer without a receipt never reaches the chat', async () => {
    const { session } = seedSession('internal-end')
    clearSession(session.id)
    bridgeObserver(session.id)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      destroySession(session.id)
      finalizeSessionTeardown(session.id, 'pty-exit', 0)
      await expect(sessionClosing(session).done).resolves.toBe('success')
    } finally {
      warn.mockRestore()
    }
    expect(chatRows(session)).toEqual([])
  })

  it.each([
    ['the CLI never fired SessionEnd', false, /did not run/],
    ['the CLI fired SessionEnd but the user hook never answered', true, /without an execution receipt/],
  ])('%s: one item of one collapsed entry, no standalone line', async (_label, fired, reason) => {
    const { session } = seedSession(`user-end-${String(fired)}`)
    const observer = bridgeObserver(session.id)
    destroySession(session.id)
    if (fired) {
      const res = await app.request(relayRequest(session.id, 'SessionEnd', observer!.id))
      expect(res.status).toBe(200)
    }
    finalizeSessionTeardown(session.id, 'pty-exit', 0)
    await sessionClosing(session).done
    await vi.advanceTimersByTimeAsync(0)
    const rows = chatRows(session)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: 'system', subtype: 'hook_summary' })
    expect(rows[0].hookSummary).toEqual([
      expect.objectContaining({
        kind: 'session-end',
        event: 'SessionEnd',
        source: 'user',
        reason: expect.stringMatching(reason),
      }),
    ])
  })

  const flags = {
    claude: {},
    codex: { codexToolHook: true },
    antigravity: { codexToolHook: true, antigravityHook: true },
  } as const
  const engines = Object.keys(flags) as (keyof typeof flags)[]
  it.each(engines.flatMap((from) => engines.filter((to) => to !== from).map((to) => [from, to] as const)))(
    '%s → %s: the leaving instance answers only for its own declarations',
    (from, to) => {
      const { session: old } = seedSession(`own-${from}-${to}`)
      clearSession(old.id)
      const register = (engine: keyof typeof flags) => {
        const regs = [...registerSessionHooks(old.id, HOOKS, { kind: 'user' }).values()]
        for (const reg of regs) Object.assign(reg, flags[engine])
        return regs
      }
      old.engine = from
      const mine = register(from)
      rememberSessionHooks(old)
      register(to)
      expect(sessionClosing(old, 'engine_switch').hooks).toEqual(mine)
      forgetSessionHooks(old)
      expect(listSession(old.id).some((hook) => mine.includes(hook))).toBe(false)
      expect(listSession(old.id)).toHaveLength(mine.length)
    },
  )
})
