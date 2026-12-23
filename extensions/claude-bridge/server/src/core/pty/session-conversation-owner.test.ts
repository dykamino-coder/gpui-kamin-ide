import { startupScope } from './session-startup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import type { EngineLaunch } from './engine-driver'
import type { SocketContext } from './session-ws-context'
import type { PtySession } from '../types/pty'

const h = vi.hoisted(() => ({
  spawn: vi.fn(() => ({ pid: 1, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), kill() {} })),
  root: '',
  found: null as string | null,
  launch: vi.fn(),
  attach: vi.fn(),
  onConversationId: null as null | ((id: string) => void),
}))
vi.mock('node-pty', () => ({
  spawn: h.spawn,
}))
vi.mock('./mcp-tasks', () => ({
  mcpIdentity: async () => ({ id: 'synthetic-endpoint', token: 'synthetic-endpoint-token' }),
  startMcpTaskDelivery: vi.fn(),
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false },
}))
vi.mock('./session-settings', () => ({
  get SESSIONS_BASE() {
    return h.root
  },
  sanitizeDirName: () => 'cwd',
  writeSessionSettings: vi.fn(() => '{}'),
  writeSessionClaudeMd: vi.fn(),
  applySyncData: vi.fn(),
}))
vi.mock('./session-env', () => ({ buildSessionEnv: () => ({}), modelForResume: (s: string) => s }))
vi.mock('./session-plugin-args', () => ({ buildSessionClaudeArgs: () => [] }))
vi.mock('./session-resume-helpers', () => ({
  findOrRecreateSettingsDir: () => h.found,
  xbasename: (s: string) => path.basename(s),
  repairTranscriptForResume: vi.fn(),
  resolveNewestInChain: () => null,
  lastModelEntryForResume: () => null,
  lastEffortEntryForResume: () => null,
}))
vi.mock('./jsonl-watcher', () => ({
  JsonlWatcher: class {
    constructor(...args: unknown[]) {
      h.onConversationId = args[5] as (id: string) => void
    }
    start = vi.fn()
    stop = vi.fn()
  },
}))
vi.mock('./session-io', () => ({
  sendToClient: vi.fn(),
  publishSessionTitle: vi.fn(),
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
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: vi.fn(), dropArchivedTranscript: vi.fn() }))

vi.mock('../engine/engine-enablement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))
vi.mock('./engine-drivers', () => ({
  engineDriver: (id: string) => ({ id, resume: 'native', launch: h.launch }),
  engineDrivers: () => [],
}))
vi.mock('../auth/tokens', () => ({ resolveToken: async () => ({ tokenId: 'tok', userName: 'tester' }) }))
vi.mock('./session-manager', () => ({
  createSession: (...args: Parameters<typeof core.createSession>) => core.createSession(...args),
  findSessionByConversation: (...args: Parameters<typeof core.findSessionByConversation>) =>
    core.findSessionByConversation(...args),
  followCompactLinks: (id: string) => id,
}))
vi.mock('./session-ws-live', () => ({ attachLiveSession: h.attach }))
vi.mock('./session-ws-agent', () => ({ sendAgentPreferences: vi.fn() }))
vi.mock('../hooks/bridge-emitter', () => ({ emitBridgeEvent: vi.fn() }))
const { handleSessionResume } = await import('./session-ws-resume-handlers')
const { sleepingChat, wakeConversationSession } = await import('./session-wake')
const logical = '00000000-0000-4000-8000-000000000011'
const native = '00000000-0000-4000-8000-000000000012'
const socket = { readyState: 1, send: vi.fn() } as any
const core = await import('./session-core')
const children: ChildProcess[] = []
beforeEach(async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-owner-'))
  vi.stubEnv('HOME', h.root)
  vi.stubEnv('USERPROFILE', h.root)
  vi.stubEnv('BRIDGE_LIFECYCLE_LOG_DIR', path.join(h.root, 'journal'))
  h.attach.mockClear()
  h.found = h.root
  h.launch.mockReset().mockImplementation(async (launch: EngineLaunch) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, HOME: h.root, USERPROFILE: h.root },
    })
    children.push(child)
    await once(child, 'spawn')
    const session = {
      id: launch.sessionId,
      tokenId: launch.tokenId,
      state: 'running',
      cliConversationId: launch.config.resumeConversationId,
      conversation: launch.config.conversation,
      launchConfig: { ...launch.config },
      settingsDir: launch.settingsDir,
      ws: socket,
      pty: { pid: child.pid, kill: () => child.kill() },
    } as unknown as PtySession
    launch.host.register(session)
    return session
  })
})
afterEach(async () => {
  core.sessions.clear()
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }),
  )
  vi.unstubAllEnvs()
  fs.rmSync(h.root, { recursive: true, force: true })
})

function saveConversation(engine: string) {
  fs.writeFileSync(
    path.join(h.root, 'conversation.json'),
    JSON.stringify({
      version: 1,
      id: logical,
      dir: h.root,
      createdAt: new Date().toISOString(),
      active: 0,
      segments: [
        {
          engine,
          nativeId: native,
          settingsDir: h.root,
          model: null,
          startedAt: new Date().toISOString(),
          pump: { bytes: 0, remainder: '' },
        },
      ],
    }),
  )
}
describe('one engine process per persisted conversation', () => {
  for (const engine of ['claude', 'codex', 'antigravity'] as const) {
    it(`${engine}: concurrent cold resumes share logical/native ownership before the watcher reports an id`, async () => {
      // Disk survives a server restart; there are initially no live sessions.
      saveConversation(engine)
      expect(core.sessions.size).toBe(0)
      const results = await Promise.allSettled(
        [0, 1].map(() => core.createSession(socket, 'tester', 'tok', { engine, resumeConversationId: logical })),
      )
      const live = [...core.sessions.values()]
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(live).toHaveLength(1)
      expect(core.findSessionByConversation('tok', logical)).toBe(live[0])
      expect(core.findSessionByConversation('tok', native)).toBe(live[0])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      expect(children).toHaveLength(1)
      expect(children[0]!.exitCode).toBeNull()
      expect(core.findSessionByConversation('other-token', logical)).toBeUndefined()
    })
  }
})

function context(): SocketContext {
  const ctx = {
    ws: socket,
    resumeLocks: new Map(),
    sessionWsMap: new Map(),
    tokenWsMap: new Map(),
    authenticatedSessionId: null,
    sendError: vi.fn(),
    retireBinding: vi.fn(),
    thinkingDisplayChoice: () => ({}),
    publishAttachedState: vi.fn(),
    broadcastTree: vi.fn(),
    beginStartup: () => (ctx.startup = startupScope()),
    ownsStartup: (op: unknown) => ctx.startup === op,
  } as unknown as SocketContext
  return ctx
}
for (const engine of ['claude', 'codex', 'antigravity'] as const) {
  for (const current of [false, true]) {
    it(`${engine}: ${current ? '1.0.181' : 'legacy'} reconnect reuses the cold owner`, async () => {
      saveConversation(engine)
      const first = context(),
        second = context()
      const resume = {
        type: 'session:resume' as const,
        token: 'synthetic',
        conversationId: logical,
        ...(engine === 'antigravity' ? {} : { engine }),
        ...(current ? { noSpawnOnNotFound: true, protocolVersion: 1 } : {}),
      }
      await Promise.all([handleSessionResume(first, { ...resume }), handleSessionResume(second, { ...resume })])
      expect(first.sendError).not.toHaveBeenCalled()
      expect(second.sendError).not.toHaveBeenCalled()
      expect(core.sessions.size).toBe(1)
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(h.launch.mock.calls[0]![0].config.engine).toBe(engine)
      expect(children).toHaveLength(1)
      expect(second.authenticatedSessionId).toBe(first.authenticatedSessionId)
      expect(h.attach).toHaveBeenCalledTimes(1)
      const reconnected = context()
      await handleSessionResume(reconnected, { ...resume })
      expect(reconnected.authenticatedSessionId).toBe(first.authenticatedSessionId)
      expect(h.launch).toHaveBeenCalledTimes(1)
      expect(h.attach).toHaveBeenCalledTimes(2)
    })
  }
}

it('refuses a chat whose list of engines is damaged once: the same start would end the same way', async () => {
  fs.writeFileSync(path.join(h.root, 'conversation.json'), '{"version":1,')
  const refused = context()
  await handleSessionResume(refused, { type: 'session:resume', token: 'synthetic', conversationId: logical })
  expect(refused.sendError).toHaveBeenCalledExactlyOnceWith(
    socket,
    expect.stringContaining('conversation.json'),
    undefined,
    undefined,
    false,
  )
  expect(h.launch).not.toHaveBeenCalled()
})

for (const engine of ['claude', 'codex', 'antigravity'] as const) {
  it(`${engine}: a wake racing a cold reconnect shares its process`, async () => {
    saveConversation(engine)
    const launch = h.launch.getMockImplementation()!
    let enter!: () => void, release!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    h.launch.mockImplementationOnce(async (input: EngineLaunch) => {
      enter()
      await released
      return launch(input)
    })
    const first = core.createSession(socket, 'tester', 'tok', { engine, resumeConversationId: logical })
    await entered
    const old = sleepingChat({
      id: 'sleeping',
      tokenId: 'tok',
      engine,
      settingsDir: h.root,
      cliConversationId: native,
      conversation: JSON.parse(fs.readFileSync(path.join(h.root, 'conversation.json'), 'utf8')),
      launchConfig: { engine, resumeConversationId: logical },
    } as PtySession)
    const waking = wakeConversationSession(socket, 'tester', old, 100, 30)
    release()
    const [owner, result] = await Promise.all([first, waking])
    expect(result).toEqual({ session: owner, reused: true })
    expect(core.sessions.size).toBe(1)
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(children).toHaveLength(1)
    expect(children[0]!.exitCode).toBeNull()
  })
  it(`${engine}: a wake finds a logical owner before its native id is known`, async () => {
    saveConversation(engine)
    const owner = await core.createSession(socket, 'tester', 'tok', { engine, resumeConversationId: logical })
    const old = sleepingChat({ ...owner, cliConversationId: null })
    const result = await wakeConversationSession(socket, 'tester', old, 100, 30)
    expect(result).toEqual({ session: owner, reused: true })
    expect(h.launch).toHaveBeenCalledTimes(1)
    expect(children).toHaveLength(1)
  })
}
