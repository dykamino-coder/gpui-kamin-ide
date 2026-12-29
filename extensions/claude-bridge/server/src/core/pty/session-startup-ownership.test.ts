import { ResumeNotFoundError } from './session-resume-not-found'
import { INPUT_BUDGET } from './session-input-budget'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const h = vi.hoisted(() => ({
  deleteData: vi.fn(),
  write: vi.fn(),
  rememberEffort: vi.fn(),
  wss: null as any,
  root: '',
  drain: vi.fn(async () => undefined),
  settleAbandoned: vi.fn(async () => undefined),
  reattach: vi.fn((session: any, ws: any) => (session.ws = ws)),
  restartEffort: vi.fn(),
  restartModel: vi.fn(),
  create: vi.fn(),
  resolve: vi.fn(),
  detach: vi.fn(),
  destroy: vi.fn(),
  find: vi.fn(),
  sessions: new Map<string, any>(),
  events: new Map<string, (data: any) => void>(),
}))
vi.mock('ws', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ws')>()
  const { EventEmitter } = await import('node:events')
  return {
    ...actual,
    WebSocketServer: class extends EventEmitter {
      constructor() {
        super()
        h.wss = this
      }
    },
  }
})
vi.mock('./effort-selection', () => ({
  effortForResume: () => null,
  forgetEffortSelection: vi.fn(),
  rememberEffortSelection: h.rememberEffort,
}))
vi.mock('./antigravity-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./antigravity-catalog')>()),
  loadAntigravityModels: vi.fn(async () => ['first-pick', 'second-pick', 'last-pick'].map((id) => ({ id, name: id }))),
}))
vi.mock('../server/ws', () => ({ registerWsRoute: vi.fn() }))
vi.mock('../auth/tokens', () => ({ resolveToken: h.resolve }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../events/bus', () => ({
  eventBus: {
    emit: (name: string, data: any) => h.events.get(name)?.({ data }),
    on: (name: string, fn: (data: any) => void) => {
      h.events.set(name, fn)
      return () => {}
    },
  },
}))
vi.mock('../hooks/bridge-emitter', () => ({ emitBridgeEvent: vi.fn() }))
vi.mock('./session-manager', () => ({
  createSession: h.create,
  destroySession: h.destroy,
  detachSession: h.detach,
  reattachSession: h.reattach,
  findSessionByConversation: h.find,
  followCompactLinks: (id: string) => id,
  writeInput: h.write,
  submitText: vi.fn(),
  resizeTerminal: vi.fn(),
  handleMcpResponse: vi.fn(),
  handleMcpDenied: vi.fn(),
  handleElicitationResponse: vi.fn(),
  getSession: (id: string) => h.sessions.get(id),
  countUserSessions: () => 0,
  restartWithSettings: (id: string, s: { model: string | null; effort: string | null }, ...rest: unknown[]) =>
    s.model !== h.sessions.get(id)?.model
      ? h.restartModel(id, s.model, ...rest)
      : h.restartEffort(id, s.effort, ...rest),
  takeRetiredSubmissions: () => ({ moved: [], returned: [] }),
  deleteSessionByConversationId: h.deleteData,
}))
vi.mock('./session-ws-agent', { spy: true })
vi.mock('./mcp-tasks', () => ({
  mcpIdentity: async () => ({ id: 'synthetic-endpoint', token: 'synthetic-endpoint-token' }),
  startMcpTaskDelivery: vi.fn(),
  drainMcpTasks: h.drain,
  settleAbandonedTasks: h.settleAbandoned,
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false },
}))
vi.mock('./session-settings', () => ({
  get SESSIONS_BASE() {
    return h.root
  },
  sanitizeDirName: () => 'fixture',
  writeSessionSettings: vi.fn(() => '{}'),
  writeSessionClaudeMd: vi.fn(),
  applySyncData: vi.fn(),
}))
vi.mock('./session-env', () => ({
  buildSessionEnv: () => ({ PATH: h.root, HOME: h.root }),
  modelForResume: (value: string) => value,
}))
vi.mock('./session-plugin-args', () => ({ buildSessionClaudeArgs: () => [] }))
vi.mock('./session-resume-helpers', () => ({
  findOrRecreateSettingsDir: () => h.root,
  xbasename: (value: string) => path.basename(value),
  repairTranscriptForResume: vi.fn(),
  resolveNewestInChain: async () => null,
  lastModelEntryForResume: () => null,
  lastEffortEntryForResume: () => null,
}))
vi.mock('./jsonl-watcher', () => ({
  JsonlWatcher: class {
    start() {}
    stop() {}
    replayAll() {}
  },
}))
vi.mock('./session-io', () => ({
  sendToClient: vi.fn(),
  resendSessionTitle: vi.fn(),
  writeInputToSession: vi.fn(),
  submitTextToSession: vi.fn(),
  resizeSessionTerminal: vi.fn(),
  attachStartupAutoResponder: vi.fn(),
  attachOutputDebounce: vi.fn(),
  clearInputThrottle: vi.fn(),
  closeTerminalQueue: vi.fn(),
}))
vi.mock('../proxy/native-mitm', () => ({ startNativeMitm: vi.fn() }))
vi.mock('../proxy/streaming-settings', () => ({ getStreamingSettings: async () => ({ enabled: false }) }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: vi.fn(), dropArchivedTranscript: vi.fn() }))
import { WebSocket } from 'ws'
import { SessionAdmissionError } from './session-admission'
import { RestartFailedError } from './session-restart-error'
import { attachSessionWebSocket } from './session-ws'
import { getSessionWs } from './session-ws-sockets'
import { SessionCliControl } from './session-cli-control'
import { sendToClient } from './session-io'
import { sendAgentPreferences } from './session-ws-agent'
import { cancelEndedSessionTasks } from './mcp-tasks'
import { completeSessionEnd } from '../hooks/session-end'
class Socket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  send = vi.fn()
  ping = vi.fn()
  terminate = vi.fn()
  close() {
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }
  message(message: any) {
    return this.listeners('message')[0]!(JSON.stringify(message))
  }
}
const makeSession = (id: string, ws: Socket) => ({
  id,
  ws,
  tokenId: 'token',
  effort: 'high',
  model: 'test',
  state: 'running',
  settingsDir: 'fixture',
  registeredTools: [],
  jsonlWatcher: { replayAll: vi.fn() },
})
let socket: Socket
let sockets: Socket[] = []
beforeEach(() => {
  vi.useFakeTimers()
  h.deleteData.mockReset()
  h.write.mockReset()
  h.rememberEffort.mockReset()
  h.restartEffort.mockReset()
  h.restartModel.mockReset()
  h.create.mockReset()
  h.resolve.mockReset().mockResolvedValue({ userName: 'tester', tokenId: 'token' })
  h.detach.mockReset()
  h.destroy.mockReset()
  h.find.mockReset()
  h.sessions.clear()
  attachSessionWebSocket({} as any)
  sockets = []
  socket = new Socket()
  sockets.push(socket)
  h.wss.emit('connection', socket)
})
afterEach(() => {
  for (const client of sockets) client.close()
  vi.clearAllTimers()
  vi.useRealTimers()
})
describe("a new chat's model is a launch argument", () => {
  // A live `/model` saves the pick as the CLI's default model; `--model` does not.
  it('starts the CLI with the model session:create names, and writes nothing to it', async () => {
    h.create.mockResolvedValue(makeSession('picked', socket))
    await socket.message({ type: 'session:create', token: 'synthetic', model: 'claude-sonnet-5-5' })
    expect(h.create.mock.calls[0]![3]).toMatchObject({ model: 'claude-sonnet-5-5' })
    expect(h.write).not.toHaveBeenCalled()
  })
  it('drops an id that could not be a model', async () => {
    h.create.mockResolvedValue(makeSession('unsafe', socket))
    await socket.message({ type: 'session:create', token: 'synthetic', model: 'x\r/model haiku' })
    expect(h.create.mock.calls[0]![3]).not.toHaveProperty('model')
  })
})

describe('INC-2026-0013 actual WebSocket startup ownership', () => {
  it('keeps only the last Antigravity model requested during a turn and restarts once at idle', async () => {
    const initial = makeSession('deferred-model', socket) as any
    initial.engine = 'antigravity'
    let busy = true
    initial.agentInput = { liveWork: () => (busy ? 'turn' : null) }
    initial.cliConversationId = 'native'
    h.sessions.set(initial.id, initial)
    h.create.mockResolvedValue(initial)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    for (const model of ['first-pick', 'second-pick', 'last-pick'])
      await socket.message({ type: 'session:change-model', model })
    await vi.advanceTimersByTimeAsync(300)
    expect(h.restartModel).not.toHaveBeenCalled()
    const replacement = { ...makeSession('replacement', socket), engine: 'antigravity' }
    h.restartModel.mockResolvedValue(replacement)
    busy = false
    await vi.advanceTimersByTimeAsync(100)
    expect(h.restartModel).toHaveBeenCalledExactlyOnceWith(initial.id, 'last-pick', socket, 'tester', 'token')
    expect(h.destroy).not.toHaveBeenCalled()
  })
  it('restates a prompt observed before the client learns its session id', async () => {
    const session = makeSession('early', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    const control = new SessionCliControl(session as any)
    control.nativeStatus('working')
    const snapshot = vi.spyOn(control, 'snapshot')
    await socket.message({ type: 'session:create', token: 'synthetic' })
    const created = socket.send.mock.calls.findIndex(([frame]) => JSON.parse(frame).type === 'session:created')
    expect(created).toBeGreaterThanOrEqual(0)
    expect(snapshot).toHaveBeenCalledOnce()
    expect(snapshot.mock.invocationCallOrder[0]).toBeGreaterThan(socket.send.mock.invocationCallOrder[created]!)
  })
  it('freezes submissions before stopping CLI and acknowledges handoff after SessionEnd completes', async () => {
    const session = makeSession('handoff', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    const control = new SessionCliControl(session as any)
    const handoff = vi.spyOn(control, 'handoff').mockReturnValue(['one', 'two'])
    await socket.message({ type: 'session:create', token: 'synthetic' })
    vi.mocked(sendToClient).mockClear()
    vi.mocked(cancelEndedSessionTasks).mockClear()
    h.destroy.mockImplementationOnce(() => {
      expect(handoff).toHaveBeenCalledOnce()
      expect(sendToClient).not.toHaveBeenCalled()
      completeSessionEnd(session as any)
    })
    await socket.message({ type: 'session:end', handoff: true })
    expect(sendToClient).toHaveBeenCalledWith(socket, {
      type: 'session:handoff',
      sessionId: 'handoff',
      transferable: ['one', 'two'],
    })
    expect(h.destroy).toHaveBeenCalledWith('handoff', 'explicit_end')
    expect(getSessionWs('handoff')).toBeUndefined()
    // The ending client aborts its calls, so their tasks are settled here.
    expect(cancelEndedSessionTasks).toHaveBeenCalledExactlyOnceWith(session)
    // A repeated end from the same socket no longer owns a session.
    await socket.message({ type: 'session:end' })
    expect(cancelEndedSessionTasks).toHaveBeenCalledOnce()
  })
  it('reports a transient read failure and accepts a resume on reconnect', async () => {
    const request = { type: 'session:resume', token: 'synthetic', conversationId: 'retry-open' }
    h.create.mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }))
    await socket.message(request)
    const error = socket.send.mock.calls.map(([raw]) => JSON.parse(raw)).find((msg) => msg.type === 'session:error')
    expect(error.error).toMatch(/retry/i)
    expect(error.retry).not.toBe(false)
    const retry = new Socket()
    sockets.push(retry)
    h.wss.emit('connection', retry)
    h.create.mockResolvedValueOnce(makeSession('restored-chat', retry))
    await retry.message(request)
    expect(getSessionWs('restored-chat')).toBe(retry)
  })

  it('INC-0074 sends a no-session result and accepts an explicit create on the same socket', async () => {
    h.create.mockRejectedValueOnce(new ResumeNotFoundError())
    await socket.message({
      type: 'session:resume',
      token: 'synthetic',
      conversationId: 'missing',
      noSpawnOnNotFound: true,
    })
    expect(h.create.mock.calls[0]![3]).toMatchObject({ noSpawnOnNotFound: true })
    expect(socket.send.mock.calls.map(([raw]) => JSON.parse(raw))).toEqual([{ type: 'session:resume-not-found' }])
    expect(h.destroy).not.toHaveBeenCalled()
    const session = makeSession('chosen', socket)
    h.create.mockResolvedValueOnce(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    expect(getSessionWs('chosen')).toBe(socket)
    expect(socket.send.mock.calls.some(([raw]) => JSON.parse(raw).type === 'session:created')).toBe(true)
  })
  describe('the lifecycle journal records how a session:resume ended', () => {
    let journal = ''
    const previous = process.env.BRIDGE_LIFECYCLE_LOG_DIR
    beforeEach(() => {
      journal = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-journal-'))
      process.env.BRIDGE_LIFECYCLE_LOG_DIR = journal
    })
    afterEach(() => {
      if (previous === undefined) delete process.env.BRIDGE_LIFECYCLE_LOG_DIR
      else process.env.BRIDGE_LIFECYCLE_LOG_DIR = previous
      fs.rmSync(journal, { recursive: true, force: true })
    })
    const rows = () =>
      fs
        .readFileSync(path.join(journal, 'lifecycle.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .map(({ event, requestKind, requestEnd }) => ({ event, requestKind, requestEnd }))
    it.each([
      ['invalid_token', () => h.resolve.mockResolvedValueOnce(null)],
      ['not_found', () => h.create.mockRejectedValueOnce(new ResumeNotFoundError())],
      ['failed', () => h.create.mockRejectedValueOnce(new Error('synthetic'))],
      ['started', () => h.create.mockResolvedValueOnce(makeSession('journal', socket))],
    ] as const)('writes %s after the request', async (end, arrange) => {
      arrange()
      await socket.message({ type: 'session:resume', token: 'synthetic', conversationId: 'journal-conversation' })
      expect(rows()).toEqual([
        { event: 'session_request', requestKind: 'resume' },
        { event: 'session_request_end', requestKind: 'resume', requestEnd: end },
      ])
    })
  })
  it.each(['session:create', 'session:resume'])('sends the input budget and engine registry on %s', async (type) => {
    h.create.mockResolvedValueOnce(makeSession('budget', socket))
    await socket.message({ type, token: 'synthetic', conversationId: 'budget-conversation' })
    const created = socket.send.mock.calls.map(([raw]) => JSON.parse(raw)).find((m) => m.type === 'session:created')
    expect(created?.inputBytes).toBe(INPUT_BUDGET.bytes)
    expect(sendAgentPreferences).toHaveBeenCalledWith(socket, 'token')
  })
  it.each(['session:create', 'session:resume'])('preserves admission error handling for %s', async (type) => {
    h.create.mockRejectedValue(new SessionAdmissionError('token', 10))
    const close = vi.spyOn(socket, 'close')
    await socket.message({ type, token: 'synthetic', conversationId: 'conversation' })
    expect(close).toHaveBeenCalledWith(4002, 'Max sessions reached')
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.destroy).not.toHaveBeenCalled()
  })
  it.each(['session:create', 'session:resume'])(
    'bounds late %s completion after close without stale indexes',
    async (type) => {
      let release!: (value: any) => void
      h.create.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve
          }),
      )
      const request = socket.message({ type, token: 'synthetic', conversationId: 'conversation' })
      await vi.waitFor(() => expect(h.create).toHaveBeenCalledOnce())
      // Started for a conversation the client holds: a blip keeps it for the
      // grace window although this process has not received input yet.
      const session = {
        ...makeSession(`late-${type}`, socket),
        inputCount: 0,
        launchConfig: { resumeConversationId: 'conversation' },
      }
      h.sessions.set(session.id, session)
      socket.close()
      release(session)
      await request
      await vi.waitFor(() => expect(h.detach).toHaveBeenCalledWith(session.id))
      expect(getSessionWs(session.id)).toBeUndefined()
      expect(socket.send.mock.calls.some(([raw]) => JSON.parse(raw).type === 'session:created')).toBe(false)
    },
  )
  it.each(['session:create', 'session:resume'])('ignores %s authentication completed after close', async (type) => {
    let release!: (value: any) => void
    h.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const request = socket.message({ type, token: 'synthetic', conversationId: 'conversation' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    socket.close()
    release({ userName: 'tester', tokenId: 'token' })
    await request
    expect(h.create).not.toHaveBeenCalled()
    expect(socket.send).not.toHaveBeenCalled()
  })
  it('destroys late startup after explicit end instead of granting network grace', async () => {
    let release!: (value: any) => void
    h.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const request = socket.message({ type: 'session:create', token: 'synthetic' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await socket.message({ type: 'session:end' })
    const session = makeSession('ended', socket)
    release(session)
    await request
    await vi.waitFor(() => expect(h.destroy).toHaveBeenCalledWith('ended', 'explicit_end'))
    expect(h.detach).not.toHaveBeenCalled()
    expect(getSessionWs('ended')).toBeUndefined()
  })
  it('cannot overwrite a replacement binding with the older completion', async () => {
    let old!: (value: any) => void
    let newer!: (value: any) => void
    h.create
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            old = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            newer = resolve
          }),
      )
    const first = socket.message({ type: 'session:create', token: 'synthetic' })
    await vi.waitFor(() => expect(old).toBeTypeOf('function'))
    const second = socket.message({ type: 'session:create', token: 'synthetic' })
    await vi.waitFor(() => expect(newer).toBeTypeOf('function'))
    const current = makeSession('new', socket)
    h.sessions.set('new', current)
    newer(current)
    await second
    old(makeSession('old', socket))
    await first
    await vi.waitFor(() => expect(h.destroy).toHaveBeenCalledWith('old', 'replace_start'))
    expect(getSessionWs('old')).toBeUndefined()
    expect(getSessionWs('new')).toBe(socket)
  })
  it('releases a resume lock and ignores a closed waiter', async () => {
    let release!: (value: any) => void
    h.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const first = socket.message({ type: 'session:resume', token: 'synthetic', conversationId: 'same' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const waiter = new Socket()
    sockets.push(waiter)
    h.wss.emit('connection', waiter)
    const second = waiter.message({ type: 'session:resume', token: 'synthetic', conversationId: 'same' })
    await Promise.resolve()
    waiter.close()
    const session = makeSession('lock-owner', socket)
    h.sessions.set(session.id, session)
    release(session)
    await first
    await second
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(getSessionWs(session.id)).toBe(socket)
  })
  it.each(['claude', 'codex', 'antigravity'])(
    'attaches a live %s stream before workspace synchronization',
    async (engine) => {
      const session = { ...makeSession('config-attach', socket), engine, launchConfig: {} }
      h.sessions.set(session.id, session)
      h.find.mockReturnValue(session)
      await socket.message({
        type: 'session:resume',
        token: 'synthetic',
        conversationId: 'policy',
        configPending: true,
        configOnAttach: true,
      })
      await vi.advanceTimersByTimeAsync(1)
      const request = socket.send.mock.calls
        .map(([frame]) => JSON.parse(frame))
        .find((f) => f.type === 'session:config-request')
      expect(request?.attachId).toBeTruthy()
      expect(getSessionWs(session.id)).toBe(socket)
      await socket.message({
        type: 'session:config-ready',
        attachId: request.attachId,
        codexHookProtocol: 1,
        hookSyncFailed: true,
      })
      expect(getSessionWs(session.id)).toBe(socket)
    },
  )
  it('does not detach a live session stolen by the replacement socket', async () => {
    const session = makeSession('stolen', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValue(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    h.find.mockReturnValue(session)
    const newer = new Socket()
    sockets.push(newer)
    h.wss.emit('connection', newer)
    await newer.message({ type: 'session:resume', token: 'synthetic', conversationId: 'same' })
    expect(getSessionWs(session.id)).toBe(newer)
    expect(sendAgentPreferences).toHaveBeenCalledWith(newer, 'token')
    expect(h.detach).not.toHaveBeenCalled()
  })
  it('drops indexes after teardown and does not report a late startup failure to a closed socket', async () => {
    const session = makeSession('destroyed', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValue(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    h.events.get('session:destroyed')!({ data: { sessionId: session.id, tokenId: 'token' } })
    expect(getSessionWs(session.id)).toBeUndefined()
    let reject!: (value: any) => void
    h.create.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail
        }),
    )
    const request = socket.message({ type: 'session:create', token: 'synthetic' })
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'))
    socket.close()
    socket.send.mockClear()
    reject(new Error('synthetic startup error'))
    await request
    expect(socket.send).not.toHaveBeenCalled()
  })
  it('real CLOSED ws send without callback emits no second cleanup error', async () => {
    vi.useRealTimers()
    const closed = new WebSocket(null as any, undefined, { autoPong: true } as any)
    ;(closed as any)._readyState = WebSocket.CLOSED
    const error = vi.fn()
    closed.on('error', error)
    expect(() => closed.send(JSON.stringify({ type: 'session:created', sessionId: 'synthetic' }))).not.toThrow()
    await new Promise((resolve) => setImmediate(resolve))
    expect(error).not.toHaveBeenCalled()
  })
  it.each(['session:change-effort', 'session:change-model'])('releases a late %s restart after close', async (type) => {
    const initial = makeSession(`initial-${type}`, socket) as any
    initial.cliConversationId = 'conversation'
    h.sessions.set(initial.id, initial)
    h.create.mockResolvedValue(initial)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    let release!: (value: any) => void
    const restart = type === 'session:change-effort' ? h.restartEffort : h.restartModel
    restart.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const request = socket.message({ type, effort: 'low', model: 'next-model' })
    // The engine's driver decides first; the restart it asks for is in flight.
    await vi.waitFor(() => expect(restart).toHaveBeenCalled())
    socket.close()
    // The resumed process has no input yet but still gets the reconnect grace window.
    const late = {
      ...makeSession(`restart-${type}`, socket),
      inputCount: 0,
      launchConfig: { resumeConversationId: 'conversation' },
    }
    release(late)
    await request
    await vi.waitFor(() => expect(h.detach).toHaveBeenCalledWith(late.id))
    expect(getSessionWs(late.id)).toBeUndefined()
  })
  it.each(['session:create', 'session:change-model'])(
    'ends a late %s startup that never received input instead of detaching it',
    async (type) => {
      // Live 05.12: each such startup stayed running and detached for the whole
      // grace window, until the token's session limit refused every new chat.
      let release!: (value: any) => void
      const pending = () =>
        new Promise((resolve) => {
          release = resolve
        })
      let request: Promise<unknown>
      if (type === 'session:create') {
        h.create.mockImplementation(pending)
        request = socket.message({ type, token: 'synthetic' })
        await vi.waitFor(() => expect(h.create).toHaveBeenCalled())
      } else {
        const initial = makeSession('initial-unclaimed', socket) as any
        initial.cliConversationId = 'conversation'
        h.sessions.set(initial.id, initial)
        h.create.mockResolvedValue(initial)
        await socket.message({ type: 'session:create', token: 'synthetic' })
        h.restartModel.mockImplementation(pending)
        request = socket.message({ type, model: 'next-model' })
        await vi.waitFor(() => expect(h.restartModel).toHaveBeenCalled())
      }
      socket.close()
      const late = { ...makeSession(`late-${type}`, socket), inputCount: 0 }
      release(late)
      await request
      expect(h.detach).not.toHaveBeenCalledWith(late.id)
      expect(h.destroy).toHaveBeenCalledWith(late.id, 'startup_unclaimed')
    },
  )
  it.each([true, false])(
    'a failed restart never closes the socket; a queued message reaches the restored session (restored=%s)',
    async (restores) => {
      const initial = makeSession('failing-initial', socket) as any
      initial.cliConversationId = 'conversation'
      h.sessions.set(initial.id, initial)
      h.create.mockResolvedValue(initial)
      await socket.message({ type: 'session:create', token: 'synthetic' })
      let fail!: (error: unknown) => void
      h.restartModel.mockImplementation(
        () =>
          new Promise((_, reject) => {
            fail = reject
          }),
      )
      const restart = socket.message({ type: 'session:change-model', model: 'next-model' })
      await vi.waitFor(() => expect(h.restartModel).toHaveBeenCalled())
      socket.send.mockClear()
      const typed = socket.message({ type: 'session:input', data: 'x' })
      await vi.advanceTimersByTimeAsync(50)
      const restored = makeSession('failing-restored', socket)
      h.sessions.set(restored.id, restored)
      fail(new RestartFailedError('synthetic start failure', restores ? (restored as any) : null))
      await restart
      await typed
      const sent = socket.send.mock.calls.map(([raw]) => JSON.parse(raw as string))
      expect(socket.readyState).toBe(WebSocket.OPEN)
      expect(sent.filter((m) => m.type === 'session:error' && m.fatal !== false)).toEqual([])
      const notices = sent.filter((m) => m.type === 'session:error').map((m) => m.error)
      expect(notices[0]).toContain('Failed to change model: synthetic start failure')
      if (restores) {
        expect(getSessionWs('failing-restored')).toBe(socket)
        expect(h.write).toHaveBeenCalledWith('failing-restored', 'x')
      } else {
        // (The driver's live "/model" attempt went to the old CLI first.)
        expect(h.write).not.toHaveBeenCalledWith(expect.anything(), 'x')
        expect(sent).toContainEqual(expect.objectContaining({ type: 'session:exit' }))
        expect(notices).toHaveLength(2)
      }
    },
  )
  it('messages queued behind a restart all wait for it and keep their order', async () => {
    const initial = makeSession('gate-initial', socket) as any
    initial.cliConversationId = 'conversation'
    h.sessions.set(initial.id, initial)
    h.create.mockResolvedValue(initial)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    let release!: (value: any) => void
    h.restartModel.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const restart = socket.message({ type: 'session:change-model', model: 'next-model' })
    await vi.waitFor(() => expect(h.restartModel).toHaveBeenCalled())
    // Two messages queue behind the restart; neither may run before it ends.
    const first = socket.message({ type: 'session:input', data: 'a' })
    const second = socket.message({ type: 'session:input', data: 'b' })
    // (The driver's live "/model" attempt went to the old CLI first.)
    const typed = () => h.write.mock.calls.filter(([, data]) => data === 'a' || data === 'b')
    await vi.advanceTimersByTimeAsync(50)
    expect(typed()).toEqual([])
    const replacement = makeSession('gate-replacement', socket)
    h.sessions.set(replacement.id, replacement)
    release(replacement)
    await Promise.all([restart, first, second])
    expect(typed()).toEqual([
      ['gate-replacement', 'a'],
      ['gate-replacement', 'b'],
    ])
  })
  it('keeps the chat bound while a model restart runs: a message sent meanwhile waits for the new session', async () => {
    // Live 05.12: the effort picked right after the model reached the server
    // while the restart had unbound the chat; 'Not authenticated' closed the
    // socket, the tab re-created its session and the restarted CLI was left
    // behind with nobody attached.
    const initial = makeSession('bound-initial', socket) as any
    initial.cliConversationId = 'conversation'
    h.sessions.set(initial.id, initial)
    h.create.mockResolvedValue(initial)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    let release!: (value: any) => void
    h.restartModel.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const restart = socket.message({ type: 'session:change-model', model: 'next-model' })
    await vi.waitFor(() => expect(h.restartModel).toHaveBeenCalled())
    socket.send.mockClear()
    const typed = socket.message({ type: 'session:input', data: 'x' })
    await vi.advanceTimersByTimeAsync(50)
    const replacement = makeSession('bound-replacement', socket)
    h.sessions.set(replacement.id, replacement)
    release(replacement)
    await restart
    await typed
    const sent = socket.send.mock.calls.map(([raw]) => JSON.parse(raw as string))
    expect(sent.filter((m) => m.type === 'session:error')).toEqual([])
    expect(socket.readyState).toBe(WebSocket.OPEN)
    expect(h.write).toHaveBeenCalledWith('bound-replacement', 'x')
    expect(getSessionWs('bound-replacement')).toBe(socket)
  })

  it.skipIf(process.platform !== 'linux' || process.env.BRIDGE_PTY_ACCEPTANCE !== '1')(
    'disposable Linux gate: delayed startup, timeout, reattach and PTY cleanup',
    async () => {
      vi.useRealTimers()
      vi.stubEnv('OCB_DETACH_GRACE_MS', '200')
      h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-owner-test-'))
      fs.writeFileSync(path.join(h.root, 'claude'), '#!/bin/sh\n[ "$1" = --version ] && exit 0\nexec /bin/sleep 60\n', {
        mode: 0o700,
      })
      const core = await import('./session-core')
      const nativeWs = await vi.importActual<typeof import('ws')>('ws')
      const server = new nativeWs.WebSocketServer({ host: '127.0.0.1', port: 0 })
      server.on('connection', (ws) => h.wss.listeners('connection')[0](ws))
      await new Promise<void>((resolve) => server.once('listening', resolve))
      const address = server.address() as { port: number }
      const { promise: started, resolve: ready } = Promise.withResolvers<void>()
      const { promise: gate, resolve: release } = Promise.withResolvers<void>()
      const { promise: lost, resolve: detached } = Promise.withResolvers<void>()
      let session!: Awaited<ReturnType<typeof core.createSession>>
      h.create.mockImplementation(async (...args: Parameters<typeof core.createSession>) => {
        session = await core.createSession(...args)
        session.cliConversationId = 'conversation'
        session.inputCount = 1 // An untouched new chat is discarded when its socket leaves.
        h.sessions.set(session.id, session)
        ready()
        await gate
        return session
      })
      h.detach.mockImplementation((id: string) => {
        core.detachSession(id)
        detached()
      })
      h.destroy.mockImplementation(core.destroySession)
      h.reattach.mockImplementation(core.reattachSession)
      h.find.mockImplementation(core.findSessionByConversation)
      const connect = async () => {
        const client = new nativeWs.WebSocket(`ws://127.0.0.1:${address.port}`)
        await new Promise<void>((resolve) => client.once('open', resolve))
        return client
      }
      try {
        const first = await connect()
        first.send(JSON.stringify({ type: 'session:create', token: 'synthetic' }))
        await started
        expect(() => process.kill(session.pty.pid, 0)).not.toThrow()
        const closed = new Promise<void>((resolve) => first.once('close', () => resolve()))
        first.close()
        await closed
        release()
        await lost
        expect(session.detachGraceTimer).toBeTruthy()
        expect(getSessionWs(session.id)).toBeUndefined()
        h.drain.mockClear()
        h.settleAbandoned.mockClear()
        const next = await connect()
        const resumed = new Promise<void>((resolve) =>
          next.on('message', (raw) => {
            if (JSON.parse(raw.toString()).type === 'session:created') resolve()
          }),
        )
        next.send(JSON.stringify({ type: 'session:resume', token: 'synthetic', conversationId: 'conversation' }))
        await resumed
        expect(getSessionWs(session.id)?.readyState).toBe(WebSocket.OPEN)
        expect(h.drain).toHaveBeenCalledTimes(1)
        expect(session.detachGraceTimer).toBeNull()
        expect(h.create).toHaveBeenCalledTimes(1)
        const exited = new Promise<void>((resolve) => session.pty.onExit(() => resolve()))
        next.close()
        await exited
        expect(h.settleAbandoned).toHaveBeenCalledWith(session, 200)
        expect(core.sessions.size).toBe(0)
        expect(getSessionWs(session.id)).toBeUndefined()
      } finally {
        release()
        for (const client of server.clients) client.terminate()
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await Promise.all(
          [...core.sessions.values()].map(
            (remaining) =>
              new Promise<void>((resolve) => {
                remaining.pty.onExit(() => resolve())
                remaining.pty.kill()
              }),
          ),
        )
        vi.unstubAllEnvs()
        if (
          path.dirname(path.resolve(h.root)) === path.resolve(os.tmpdir()) &&
          path.basename(h.root).startsWith('startup-owner-test-')
        )
          fs.rmSync(h.root, { recursive: true, force: true })
      }
    },
    15_000,
  )
})

describe('AB-01 delete-data authentication', () => {
  it('refuses deletion before authentication', async () => {
    await socket.message({ type: 'session:delete-data', conversationId: '11111111-2222-3333-4444-555555555555' })
    expect(h.deleteData).not.toHaveBeenCalled()
  })
  it('passes the authenticated token namespace for legitimate deletion', async () => {
    h.create.mockImplementation(async (ws) => makeSession('delete-owner', ws))
    await socket.message({ type: 'session:create', token: 'synthetic' })
    await socket.message({ type: 'session:delete-data', conversationId: '11111111-2222-3333-4444-555555555555' })
    expect(h.deleteData).toHaveBeenCalledWith('11111111-2222-3333-4444-555555555555', 'tester', 'token')
    const sent = () => vi.mocked(sendToClient).mock.calls.map(([, frame]) => frame)
    expect(sent()).toContainEqual({
      type: 'session:delete-result',
      conversationId: '11111111-2222-3333-4444-555555555555',
      ok: true,
    })
    // A failed deletion (an engine kept its copy) reaches the client with the reason.
    const { ConversationDeletionError } = await import('./deletion-error')
    h.deleteData.mockRejectedValueOnce(
      new ConversationDeletionError(
        'engine',
        'Antigravity could not delete this conversation from its home; try again.',
      ),
    )
    await socket.message({ type: 'session:delete-data', conversationId: '11111111-2222-3333-4444-666666666666' })
    expect(sent()).toContainEqual({
      type: 'session:delete-result',
      conversationId: '11111111-2222-3333-4444-666666666666',
      ok: false,
      error: 'Antigravity could not delete this conversation from its home; try again.',
      code: 'engine',
    })
    // A server fault reaches the client without its paths.
    h.deleteData.mockRejectedValueOnce(new Error("EPERM: operation not permitted, rmdir '/home/bridge/x'"))
    await socket.message({ type: 'session:delete-data', conversationId: '11111111-2222-3333-4444-777777777777' })
    expect(sent()).toContainEqual({
      type: 'session:delete-result',
      conversationId: '11111111-2222-3333-4444-777777777777',
      ok: false,
      error: 'The server could not finish deleting this conversation; try again.',
      code: 'server',
    })
  })
})
describe('INC-2026-0099 effort selection through the real WebSocket handler', () => {
  it('applies a picked effort by a restart with --effort and types no /effort into the CLI', async () => {
    // `/effort <level>` typed into the CLI saves the level as the user's
    // default for new sessions; a chat's pick stays in the chat.
    const session = {
      ...makeSession('live-effort', socket),
      cliConversationId: 'chosen-conversation',
      state: 'running',
      pty: { onData: () => ({ dispose() {} }) },
    }
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    h.restartEffort.mockResolvedValueOnce({ ...session, id: 'live-effort-restarted', effort: 'xhigh' })
    await socket.message({ type: 'session:change-effort', effort: 'xhigh' })
    expect(h.write).not.toHaveBeenCalledWith(session.id, expect.stringContaining('/effort'))
    await vi.waitFor(() => expect(h.restartEffort.mock.calls[0]?.slice(0, 2)).toEqual([session.id, 'xhigh']))
  })
  it('does not remember a failed live write when the restart also fails', async () => {
    const session = { ...makeSession('dead-effort', socket), cliConversationId: 'not-changed' }
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    h.write.mockReturnValueOnce(false)
    h.restartEffort.mockRejectedValueOnce(new Error('synthetic restart failure'))
    await socket.message({ type: 'session:change-effort', effort: 'xhigh' })
    expect(h.rememberEffort).not.toHaveBeenCalled()
    expect(session.effort).toBe('high')
  })
})
