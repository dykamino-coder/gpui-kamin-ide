import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { handleLocalHookResponse } from '../hooks/dispatcher'
import { clearHookNotices } from '../hooks/hook-notices'
import { clearSession, listSession, registerSessionHooks } from '../hooks/registry'
import type { HookSettings } from '../hooks/types'

const h = vi.hoisted(() => ({
  wss: null as any,
  sessions: new Map<string, any>(),
  create: vi.fn(),
  hibernate: vi.fn(),
  findByConv: vi.fn<(tokenId: string, convId: string) => any>(() => undefined),
  graceMs: 200,
  handles: new Set<{ awakeSessionId: () => string | null; hibernate: () => boolean }>(),
}))

vi.mock('ws', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ws')>()
  const { EventEmitter: EE } = await import('node:events')
  return {
    ...actual,
    WebSocketServer: class extends EE {
      constructor() {
        super()
        h.wss = this
      }
    },
  }
})
vi.mock('../server/ws', () => ({ registerWsRoute: vi.fn() }))

vi.mock('../auth/tokens', () => ({
  resolveToken: vi.fn(async () => ({ tokenId: 'tok', userName: 'alice', isAdmin: false })),
}))
vi.mock('../events/bus', () => ({ eventBus: { on: vi.fn(), emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
vi.mock('../storage/user-storage', () => ({ resolveUserProjectPath: vi.fn((_u: string, p: string) => p) }))
vi.mock('./claude-permissions', () => ({ publishClaudePermissions: vi.fn(), nativeClaudePermissions: vi.fn() }))
vi.mock('./session-cli-control', () => ({
  sessionCliControl: () => ({ inputReady: () => true, authoritative: () => true, snapshot: vi.fn() }),
}))
vi.mock('./session-codex', () => ({ codexBinding: () => undefined, saveCodexChoice: vi.fn() }))
vi.mock('./session-io', () => ({
  resendSessionTitle: vi.fn(),
  sendToClient: (ws: { readyState: number; send: (s: string) => void }, msg: unknown) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg))
  },
}))
vi.mock('./session-core', () => ({
  sessions: h.sessions,
  createSession: h.create,
  destroySession: vi.fn(),
  detachSession: vi.fn(),
  detachGraceMs: () => h.graceMs,
  findSessionByConversation: h.findByConv,
  getSession: (id: string) => h.sessions.get(id),
  getSessionTree: () => [],
  submitText: vi.fn(),
  hibernateSession: h.hibernate,
}))
vi.mock('./session-hibernation', () => ({
  registerHibernationHandle: (handle: { awakeSessionId: () => string | null; hibernate: () => boolean }) => {
    h.handles.add(handle)
    return Object.assign(() => h.handles.delete(handle), { refresh: vi.fn() })
  },
  acquireWakeSlot: vi.fn(async () => () => {}),
  promoteWake: vi.fn(),
}))

import { attachSessionWebSocket } from './session-ws'
import { runtimeCounterValues } from '../utils/runtime-counters'

class FakeSocket extends EventEmitter {
  readyState = 1
  sent: any[] = []
  send = vi.fn((raw: string, cb?: (err?: Error) => void) => {
    this.sent.push(JSON.parse(raw))
    cb?.()
  })
  close = vi.fn(() => {
    this.readyState = 3
    this.emit('close')
  })
  async message(payload: Record<string, unknown>): Promise<void> {
    this.emit('message', Buffer.from(JSON.stringify(payload)))
    await new Promise((r) => setImmediate(r))
  }
}

const HOOKS: HookSettings = {
  SessionEnd: [{ hooks: [{ type: 'command', command: 'echo done', host: 'local' }] }],
}

function makeSession(id: string, engine: AgentEngineId, ws: FakeSocket) {
  const s = {
    id,
    engine,
    tokenId: 'tok',
    userName: 'alice',
    ws,
    cwd: '/work',
    settingsDir: '/tmp/s',
    cliConversationId: `conv-${id}`,
    model: 'claude-sonnet',
    effort: 'medium',
    streamProtocol: 1,
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    pty: { cols: 80, rows: 24, kill: vi.fn(), resize: vi.fn() },
    launchConfig: { engine, cwd: '/work' },
  }
  h.sessions.set(id, s)
  const reg = [...registerSessionHooks(id, HOOKS, { kind: 'user', client: true }).values()][0]!
  if (engine !== 'claude') {
    reg.codexToolHook = true
    reg.bridgeHook = true
    if (engine === 'antigravity') reg.antigravityHook = true
  }
  return { session: s, hook: reg }
}

describe('hibernated session socket: stay asleep and deferred SessionEnd on close', () => {
  let socket: FakeSocket

  beforeEach(() => {
    h.sessions.clear()
    h.create.mockReset()
    h.hibernate.mockReset()
    h.findByConv.mockReset().mockReturnValue(undefined)
    h.graceMs = 200
    h.handles.clear()
    attachSessionWebSocket({} as any)
    socket = new FakeSocket()
    h.wss.emit('connection', socket, { url: '/ws/session', headers: {} })
  })

  afterEach(() => {
    socket.close()
    for (const id of [...h.sessions.keys()]) {
      clearSession(id)
      clearHookNotices(id)
    }
    h.sessions.clear()
    vi.useRealTimers()
  })

  async function sleepSession(id: string, engine: AgentEngineId) {
    const { session, hook } = makeSession(id, engine, socket)
    h.create.mockResolvedValueOnce(session)
    h.hibernate.mockImplementationOnce(async () => {
      h.sessions.delete(id)
      clearSession(id)
    })
    await socket.message({ type: 'session:create', token: 'tok', cwd: '/work' })
    await vi.waitFor(() => expect(socket.sent.some((m) => m.type === 'session:created')).toBe(true))
    const handle = [...h.handles][0]!
    expect(handle.hibernate()).toBe(true)
    expect(listSession(id)).toEqual([])
    return { session, hook }
  }

  it('reports socket registry ownership and releases every closed connection', async () => {
    socket.close()
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 50; i++) {
        socket = new FakeSocket()
        h.wss.emit('connection', socket, { url: '/ws/session', headers: {} })
        const { session } = makeSession(`resource-${round}-${i}`, 'claude', socket)
        h.create.mockResolvedValueOnce(session)
        await socket.message({ type: 'session:create', token: 'tok', cwd: '/work' })
        expect(runtimeCounterValues()).toMatchObject({ sessionSockets: 1, tokenSocketSets: 1, tokenSockets: 1 })
        socket.close()
        expect(runtimeCounterValues()).toMatchObject({
          sessionSockets: 0,
          tokenSocketSets: 0,
          tokenSockets: 0,
          resumeLocks: 0,
        })
        clearSession(session.id)
        h.sessions.delete(session.id)
      }
    }
  })

  it('stays asleep on executor announcements, receipts, conversation acks and hook responses', async () => {
    await sleepSession('s-quiet', 'antigravity')
    for (const msg of [
      { type: 'mcp:executor-ready', executorId: 'exec-1' },
      {
        type: 'mcp:receipt',
        sessionId: 's-quiet',
        requestId: 'r-1',
        taskOwner: 't',
        executorId: 'e',
        state: 'acknowledged',
      },
      { type: 'session:conversation-id-ack', sessionId: 's-quiet', conversationId: 'conv-s-quiet', revision: 1 },
      {
        type: 'hook:response',
        requestId: 'req-1',
        result: { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 2 },
      },
    ])
      await socket.message(msg)
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(socket.sent.filter((m) => m.type === 'hook:execute')).toEqual([])
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: closing a sleeping chat via session:end runs SessionEnd exactly once',
    async (engine) => {
      const { hook } = await sleepSession(`s-end-${engine}`, engine)
      const endPromise = socket.message({ type: 'session:end' })
      await vi.waitFor(() => expect(socket.sent.filter((m) => m.type === 'hook:execute')).toHaveLength(1))
      const exec = socket.sent.find((m) => m.type === 'hook:execute')
      expect(exec).toMatchObject({ event: 'SessionEnd', hookId: hook.id })
      handleLocalHookResponse(socket as any, exec.requestId, {
        stdout: '',
        stderr: '',
        exitCode: 0,
        outcome: 'success',
        durationMs: 3,
      })
      await endPromise
      await vi.waitFor(() => expect(listSession(`s-end-${engine}`)).toEqual([]))
      expect(socket.sent.filter((m) => m.type === 'hook:execute')).toHaveLength(1)
    },
  )

  it('runs zero SessionEnd hooks when a sleeping chat wakes up instead of closing', async () => {
    await sleepSession('s-wake', 'antigravity')
    const { session: woken } = makeSession('s-wake-2', 'antigravity', socket)
    h.create.mockResolvedValueOnce(woken)
    await socket.message({ type: 'session:submitText', data: 'hello' })
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(socket.sent.filter((m) => m.type === 'hook:execute')).toEqual([])
  })

  it('schedules deferred SessionEnd on sleeping socket close unless conversation resumes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
    const dispatcher = await import('../hooks/dispatcher')
    const dispatchSpy = vi.spyOn(dispatcher, 'dispatchHook').mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
      outcome: 'success',
      durationMs: 1,
    })
    try {
      const { session } = makeSession('s-drop', 'claude', socket)
      h.create.mockResolvedValueOnce(session)
      h.hibernate.mockImplementationOnce(async () => {
        h.sessions.delete('s-drop')
        clearSession('s-drop')
      })
      socket.emit('message', Buffer.from(JSON.stringify({ type: 'session:create', token: 'tok', cwd: '/work' })))
      await vi.advanceTimersByTimeAsync(10)
      expect([...h.handles][0]!.hibernate()).toBe(true)

      socket.close()
      await vi.advanceTimersByTimeAsync(199)
      expect(dispatchSpy).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5)
      expect(dispatchSpy).toHaveBeenCalledTimes(1)
      expect(dispatchSpy.mock.calls[0]![2]).toMatchObject({ hook_event_name: 'SessionEnd', reason: 'detach_grace' })
    } finally {
      dispatchSpy.mockRestore()
    }
  })
})
