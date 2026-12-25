import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { destroySession, finalizeSessionTeardown, hibernateSession, sessions } from '../pty/session-core'
import { rejectAllPending } from '../pty/session-mcp-call'
import type { PtySession } from '../types/pty'
import { clearHookNotices } from './hook-notices'
import { handleLocalHookResponse } from './dispatcher'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { createHooksRoutes } from './routes'
import { SESSION_END_TIMEOUT_MS, completeSessionEnd, sessionClosing, startBridgeSessionEnd } from './session-end'
import type { HookSettings } from './types'

class FakeSocket extends EventEmitter {
  readyState = 1
  frames: any[] = []
  send = vi.fn((raw: string, cb?: (err?: Error) => void) => {
    this.frames.push(JSON.parse(raw))
    cb?.()
  })
}

const HOOKS: HookSettings = {
  SessionEnd: [{ hooks: [{ type: 'command', command: 'echo done', host: 'local' }] }],
}

function seed(id: string, engine: AgentEngineId, ws = new FakeSocket()) {
  const session = {
    id,
    engine,
    pty: { kill: vi.fn(), pid: 1 },
    ws,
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
  const reg = [...registerSessionHooks(id, HOOKS, { kind: 'user', client: true }).values()][0]!
  if (engine === 'codex') {
    reg.codexToolHook = true
    reg.bridgeHook = true
  } else if (engine === 'antigravity') {
    reg.codexToolHook = true
    reg.antigravityHook = true
    reg.bridgeHook = true
  } else {
    registerSessionHooks(id, { SessionEnd: [{ hooks: [{ type: 'command', command: ':' }] }] }, { kind: 'bridge' })
  }
  return { session, ws, hook: reg }
}

const hookRows = (ws: FakeSocket) => ws.frames.filter((m) => m.type === 'jsonl:entries').flatMap((m) => m.entries)
const hookExecs = (ws: FakeSocket) => ws.frames.filter((m) => m.type === 'hook:execute')

const relayEnd = (sessionId: string, hookId: string) =>
  new Request(`http://127.0.0.1/api/hooks/${sessionId}/SessionEnd/${hookId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer mcp-secret',
      'X-Bridge-Hook-Relay': 'command',
    },
    body: JSON.stringify({ hook_event_name: 'SessionEnd', reason: 'other' }),
  })

describe('hibernation and restart are not SessionEnd across all three engines', () => {
  const app = createHooksRoutes()

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    rejectAllPending('cleanup')
    vi.useRealTimers()
    for (const id of [...sessions.keys()]) {
      clearSession(id)
      clearHookNotices(id)
      sessions.delete(id)
    }
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: repeated hibernations and in-conversation restarts never run SessionEnd or emit chat rows',
    async (engine) => {
      const ws = new FakeSocket()
      for (let cycle = 0; cycle < 3; cycle++) {
        const { session, hook } = seed(`hib-${engine}-${cycle}`, engine, ws)
        const sleeping = hibernateSession(session.id)
        if (engine === 'claude') {
          // Simulate Claude CLI catching SIGHUP and firing its rewritten SessionEnd relay.
          const res = await app.request(relayEnd(session.id, hook.id))
          expect(res.status).toBe(200)
        }
        finalizeSessionTeardown(session.id, 'pty-exit', 0)
        await sleeping
      }
      // In-conversation settings restart (model/effort) also must not trigger SessionEnd,
      // decided by stop reason rather than a manual isRestarting flag.
      const { session: restarting, hook: restartHook } = seed(`restart-${engine}`, engine, ws)
      destroySession(restarting.id, 'model_restart')
      if (engine === 'claude') {
        const res = await app.request(relayEnd(restarting.id, restartHook.id))
        expect(res.status).toBe(200)
      }
      finalizeSessionTeardown(restarting.id, 'pty-exit', 0)
      await sessionClosing(restarting).done

      expect(hookExecs(ws)).toEqual([])
      expect(hookRows(ws)).toEqual([])
      expect(ws.frames.some((m) => m.type === 'session:closing' || m.type === 'session:closed')).toBe(false)
    },
  )

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: engine switch still runs SessionEnd for the leaving engine even with isRestarting set',
    async (engine) => {
      const { session, ws, hook } = seed(`switch-${engine}`, engine)
      // switchSessionEngine sets old.isRestarting = true before retiring old (session-core.ts:1355/1408).
      session.isRestarting = true
      sessionClosing(session, 'engine_switch')
      let relayPromise: Promise<Response> | undefined
      if (engine === 'claude') {
        relayPromise = Promise.resolve(app.request(relayEnd(session.id, hook.id)))
        await vi.waitFor(() => expect(hookExecs(ws)).toHaveLength(1))
      }
      const delivery = startBridgeSessionEnd(session, 'engine_switch')
      expect(delivery).toBeDefined()
      const execs = hookExecs(ws)
      expect(execs).toHaveLength(1)
      expect(execs[0]).toMatchObject({ type: 'hook:execute', event: 'SessionEnd', hookId: hook.id })
      handleLocalHookResponse(ws, execs[0].requestId, {
        stdout: '',
        stderr: '',
        exitCode: 0,
        outcome: 'success',
        durationMs: 4,
      })
      if (relayPromise) expect((await relayPromise).status).toBe(200)
      await delivery
      expect(completeSessionEnd(session)).toBe('success')
      expect(hookRows(ws)).toEqual([])
    },
  )

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: closing the chat runs SessionEnd once and settles cleanly on receipt',
    async (engine) => {
      const { session, ws, hook } = seed(`close-${engine}`, engine)
      destroySession(session.id, 'explicit_end')
      let relayPromise: Response | Promise<Response> | undefined
      if (engine === 'claude') {
        // Real Claude CLI invokes its SessionEnd relay before the PTY exits.
        relayPromise = app.request(relayEnd(session.id, hook.id))
        await vi.waitFor(() => expect(hookExecs(ws)).toHaveLength(1))
      }
      finalizeSessionTeardown(session.id, 'pty-exit', 0)
      await vi.advanceTimersByTimeAsync(0)
      const execs = hookExecs(ws)
      expect(execs).toHaveLength(1)
      expect(execs[0]).toMatchObject({ type: 'hook:execute', event: 'SessionEnd', hookId: hook.id })
      if (engine !== 'claude') {
        // Budgeted timeout must not mutate the verified declaration's timeout field.
        expect(execs[0].timeoutMs).toBe(SESSION_END_TIMEOUT_MS)
        expect(execs[0].codexToolHook).toEqual({
          source: 'user',
          matcher: undefined,
          handler: { type: 'command', command: 'echo done', host: 'local' },
        })
      }
      handleLocalHookResponse(ws, execs[0].requestId, {
        stdout: '',
        stderr: '',
        exitCode: 0,
        outcome: 'success',
        durationMs: 5,
      })
      if (relayPromise) expect((await relayPromise).status).toBe(200)
      await expect(sessionClosing(session).done).resolves.toBe('success')
      expect(hookRows(ws)).toEqual([])
      expect(ws.frames.some((m) => m.type === 'session:closed' && m.outcome === 'success')).toBe(true)
      expect(listSession(session.id)).toEqual([])
    },
  )
})
