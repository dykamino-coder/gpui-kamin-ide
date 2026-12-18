import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const root = await vi.hoisted(async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const os = await vi.importActual<typeof import('node:os')>('node:os')
  return fs.mkdtempSync(path.join(os.tmpdir(), 'admission-test-'))
})
const h = vi.hoisted(() => ({
  root,
  exits: [] as Promise<void>[],
  spawn: vi.fn(),
  settings: vi.fn(),
  sync: vi.fn(),
  watcher: vi.fn(),
  env: vi.fn(() => ({})),
  stream: vi.fn(async () => ({ enabled: false })),
  room: vi.fn(),
}))
vi.mock('os', async (original) => {
  const real = await original<typeof import('os')>()
  return { ...real, default: { ...real, homedir: () => h.root }, homedir: () => h.root }
})
vi.mock('./session-hibernation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./session-hibernation')>()
  return {
    ...actual,
    makeRoomForOneMore: (...args: Parameters<typeof actual.makeRoomForOneMore>) => {
      h.room()
      return actual.makeRoomForOneMore(...args)
    },
  }
})
vi.mock('node-pty', () => ({ spawn: h.spawn }))
vi.mock('./mcp-tasks', () => ({
  mcpIdentity: async () => ({ id: 'synthetic-endpoint', token: 'synthetic-endpoint-token' }),
  startMcpTaskDelivery: vi.fn(),
  drainMcpTasks: vi.fn(async () => undefined),
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false },
}))
vi.mock('./session-settings', () => ({
  get SESSIONS_BASE() {
    return h.root
  },
  sanitizeDirName: () => 'test',
  writeSessionSettings: h.settings,
  writeSessionClaudeMd: vi.fn(),
  applySyncData: h.sync,
}))
vi.mock('./session-env', () => ({ buildSessionEnv: h.env, modelForResume: (s: string) => s }))
vi.mock('./session-plugin-args', () => ({ buildSessionClaudeArgs: () => [] }))
vi.mock('./session-resume-helpers', () => ({
  findOrRecreateSettingsDir: () => h.root,
  xbasename: (s: string) => path.basename(s),
  repairTranscriptForResume: vi.fn(),
  resolveNewestInChain: async () => null,
  lastModelEntryForResume: () => null,
  lastEffortEntryForResume: () => null,
}))
vi.mock('./jsonl-watcher', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./jsonl-watcher')>()),
  JsonlWatcher: class {
    start = h.watcher
    stop = vi.fn()
  },
}))
vi.mock('./session-io', () => ({
  resendSessionTitle: vi.fn(),
  sendToClient: vi.fn(),
  writeInputToSession: vi.fn(),
  submitTextToSession: vi.fn(),
  resizeSessionTerminal: vi.fn(),
  attachStartupAutoResponder: vi.fn(),
  attachOutputDebounce: vi.fn(),
  clearInputThrottle: vi.fn(),
  closeTerminalQueue: vi.fn(),
}))
vi.mock('../proxy/native-mitm', () => ({ startNativeMitm: vi.fn() }))
vi.mock('../proxy/streaming-settings', () => ({ getStreamingSettings: h.stream }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn() }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: vi.fn(), dropArchivedTranscript: vi.fn() }))
let core: typeof import('./session-core')
let configuredLimit: number
async function loadCore(limit: number) {
  vi.stubEnv('BRIDGE_MAX_SESSIONS', String(limit))
  if (configuredLimit !== limit) {
    vi.resetModules()
    core = await import('./session-core')
    configuredLimit = limit
  }
}
const socket = { readyState: 1, send: vi.fn() } as any
// Transform the runtime graph before any case's setup/startup budget begins.
await loadCore(2)
beforeEach(async () => {
  fs.mkdirSync(h.root, { recursive: true })
  h.exits = []
  h.spawn.mockReset().mockImplementation(() => {
    const exits = new Set<(event: { exitCode: number }) => void>()
    let exited!: () => void
    h.exits.push(
      new Promise<void>((resolve) => {
        exited = resolve
      }),
    )
    return {
      pid: 1,
      onData: vi.fn(() => ({ dispose() {} })),
      onExit: vi.fn((callback: (event: { exitCode: number }) => void) => {
        exits.add(callback)
        return { dispose: () => exits.delete(callback) }
      }),
      kill: vi.fn(() =>
        queueMicrotask(() => {
          for (const callback of [...exits]) callback({ exitCode: 0 })
          exited()
        }),
      ),
    }
  })
  h.settings.mockReset().mockReturnValue('{}')
  h.sync.mockReset()
  h.watcher.mockReset()
  h.env.mockReset().mockReturnValue({})
  h.stream.mockReset().mockResolvedValue({ enabled: false })
  await loadCore(2)
})

afterEach(async () => {
  await Promise.all([...core.sessions.values()].filter((s) => s.pty).map((s) => core.hibernateSession(s.id)))
  expect([...core.sessions.values()].every((s) => !s.pty)).toBe(true)
  // Quota-only placeholder records have no PTY or lifecycle resources.
  core.sessions.clear()
  if (
    path.dirname(path.resolve(h.root)) !== path.resolve(os.tmpdir()) ||
    !path.basename(h.root).startsWith('admission-test-')
  )
    throw new Error('unexpected fixture root')
  fs.rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  vi.unstubAllEnvs()
  vi.clearAllTimers()
  vi.useRealTimers()
})
describe('a replacement start', () => {
  it('needs no place of its own and is bounded only by how many overlap at once', async () => {
    const { SessionAdmission } = await import('./session-admission')
    const admission = new SessionAdmission(
      () => 2,
      () => 2,
      2,
      2,
      () => 0,
      2,
    )
    expect(() => admission.reserve('token')).toThrow('Server session limit reached')
    const first = admission.reserve('token', true)
    const second = admission.reserve('token', true)
    expect(() => admission.reserve('token', true)).toThrow('changing their engine at once (2)')
    first()
    first()
    admission.reserve('token', true)
    expect(() => admission.reserve('token', true)).toThrow('changing their engine at once (2)')
    second()
    expect(() => admission.reserve('token')).toThrow('Server session limit reached')
  })
})
describe('INC-2026-0012 actual core admission', () => {
  it('fake CLI delayed startup respects actual core cancellation and releases admission', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
    vi.stubEnv('BRIDGE_FAKE_CLI_HOME', os.homedir())
    vi.stubEnv('BRIDGE_FAKE_CLI_STARTUP_DELAY_MS', '30000')
    const controller = new AbortController()
    const starting = core.createSession(socket, 'tester', 'token', {}, controller.signal)
    controller.abort()
    await expect(starting).rejects.toThrow()
    expect(h.spawn).not.toHaveBeenCalled()
    expect(h.settings).not.toHaveBeenCalled()
    expect(core.sessions.size).toBe(0)
    vi.stubEnv('BRIDGE_FAKE_CLI_STARTUP_DELAY_MS', '0')
    await core.createSession(socket, 'tester', 'token')
    expect(h.spawn.mock.calls[0]![0]).toBe(process.execPath)
    expect(h.spawn.mock.calls[0]![1][0]).toContain('fake-claude.mjs')
  })
  it('production session spawn cannot select fake even with the switch enabled', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
    await core.createSession(socket, 'tester', 'token')
    expect(h.spawn.mock.calls[0]![0]).toBe(process.platform === 'win32' ? 'claude.cmd' : 'claude')
    expect(h.spawn.mock.calls[0]![1]).toEqual([])
  })

  it('reserves capacity while the real snapshot lock blocks concurrent startup', async () => {
    // Import the same real lock instance as the reset core module.
    const { withUserSyncLock } = await import('../sync/lock')
    let release!: () => void
    const blocked = withUserSyncLock(
      'synthetic-hash',
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    await Promise.resolve()
    const created = Promise.allSettled(
      Array.from({ length: 4 }, () => core.createSession(socket, 'tester', 'token', { bearerHash: 'synthetic-hash' })),
    )
    release()
    await blocked
    const results = await created
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2)
    expect(h.spawn).toHaveBeenCalledTimes(2)
    expect(core.sessions.size).toBe(2)
  })
  it('applies the per-token cap to cold resume in the shared core', async () => {
    // Raise global budget by reloading, leaving the per-token budget authoritative.
    await loadCore(200)
    for (let i = 0; i < 10; i++) core.sessions.set(`existing-${i}`, { tokenId: 'token', state: 'running' } as any)
    await expect(
      core.createSession(socket, 'tester', 'token', { resumeConversationId: 'conversation' }),
    ).rejects.toThrow('Max sessions')
    expect(h.spawn).not.toHaveBeenCalled()
  })
  it.each(['settings', 'sync', 'env', 'spawn'] as const)(
    'releases reservations after %s startup failure',
    async (stage) => {
      h[stage].mockImplementationOnce(() => {
        throw new Error('synthetic failure')
      })
      await expect(core.createSession(socket, 'tester', 'token', { bearerHash: 'synthetic-hash' })).rejects.toThrow(
        'synthetic failure',
      )
      const next = await core.createSession(socket, 'tester', 'token', { bearerHash: 'synthetic-hash' })
      expect(next.state).toBe('running')
      const last = await core.createSession(socket, 'tester', 'other-token')
      expect(last.state).toBe('running')
      expect(core.sessions.size).toBe(2)
    },
  )
  it('cancels a blocked startup before spawn and releases the reservation', async () => {
    const { withUserSyncLock } = await import('../sync/lock')
    let release!: () => void
    const blocked = withUserSyncLock(
      'synthetic-hash',
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    await Promise.resolve()
    const controller = new AbortController()
    const rejected = expect(
      core.createSession(socket, 'tester', 'token', { bearerHash: 'synthetic-hash' }, controller.signal),
    ).rejects.toThrow()
    controller.abort()
    release()
    await blocked
    await rejected
    expect(h.spawn).not.toHaveBeenCalled()
    await core.createSession(socket, 'tester', 'token')
    await core.createSession(socket, 'tester', 'other')
    expect(core.sessions.size).toBe(2)
  })
  it('replaces a restart slot at full quota without a third PTY', async () => {
    const first = await core.createSession(socket, 'tester', 'token')
    first.cliConversationId = 'conversation'
    await core.createSession(socket, 'tester', 'other')
    const replacement = await core.restartWithModel(first.id, 'test-model', socket, 'tester', 'token')
    expect(core.sessions.size).toBe(2)
    expect(core.sessions.has(first.id)).toBe(false)
    expect(core.sessions.get(replacement.id)).toBe(replacement)
  })
  it('lets a chat change its engine at full quota: the replacement takes its place', async () => {
    const first = await core.createSession(socket, 'tester', 'token')
    await core.createSession(socket, 'tester', 'other')
    await expect(core.createSession(socket, 'tester', 'token')).rejects.toThrow('Server session limit reached')

    const next = await core.createSession(socket, 'tester', 'token', { replaces: first })
    expect(core.sessions.get(next.id)).toBe(next)
    // A session that is not the live one of this token takes no one's place.
    await core.hibernateSession(first.id)
    await core.hibernateSession(next.id)
    await core.createSession(socket, 'tester', 'token')
    await expect(core.createSession(socket, 'tester', 'token', { replaces: first })).rejects.toThrow(
      'Server session limit reached',
    )
  })
  it('a refused start leaves its conversation free to delete and puts no chat to sleep', async () => {
    await core.createSession(socket, 'tester', 'a')
    await core.createSession(socket, 'tester', 'b')
    h.room.mockClear()
    await expect(
      core.createSession(socket, 'tester', 'token', {
        resumeConversationId: 'conv-refused',
        bearerHash: 'synthetic-hash',
      }),
    ).rejects.toThrow('Server session limit reached')
    expect(core.isConversationOpening('token', 'conv-refused')).toBe(false)
    expect(h.room).not.toHaveBeenCalled()
  })
  it('reattaches a live session at full quota without admission', async () => {
    const first = await core.createSession(socket, 'tester', 'token')
    await core.createSession(socket, 'tester', 'other')
    core.reattachSession(first, socket)
    expect(core.sessions.size).toBe(2)
    expect(h.spawn).toHaveBeenCalledTimes(2)
  })
  it('counts per-token reservations across distinct cold conversations', async () => {
    await loadCore(200)
    const results = await Promise.allSettled(
      Array.from({ length: 11 }, (_, i) =>
        core.createSession(socket, 'tester', 'token', {
          resumeConversationId: `conv-${i}`,
          bearerHash: 'synthetic-hash',
        }),
      ),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10)
    expect(h.spawn).toHaveBeenCalledTimes(10)
  })
  it('does not let detached sessions that never received input fill the per-token limit', async () => {
    // Live 05.12: a new Antigravity tab that never sent a message left one
    // detached engine per retry until "Max sessions reached (10)".
    vi.useFakeTimers()
    await loadCore(200)
    const filled = []
    for (let i = 0; i < 10; i++) filled.push(await core.createSession(socket, 'tester', 'token'))
    // Somebody typed into the first; the second continues a conversation the
    // client holds (resumed, no input in this process yet): both keep grace.
    filled[0]!.inputCount = 1
    filled[1]!.state = 'exiting'
    const resumed = await core.createSession(socket, 'tester', 'token', { resumeConversationId: 'conversation' })
    filled[1] = resumed
    for (const session of filled) core.detachSession(session.id)
    const next = await core.createSession(socket, 'tester', 'token')
    expect(next.state).toBe('running')
    expect(filled[0]!.state).toBe('running')
    expect(resumed.state).toBe('running')
    // Destroyed: exiting, or already exited by the synthetic PTY.
    expect(filled.slice(2).every((session) => session.state !== 'running')).toBe(true)
    // An attached session, even one without input, is somebody's open chat.
    for (let i = 0; i < 7; i++) await core.createSession(socket, 'tester', 'token')
    await expect(core.createSession(socket, 'tester', 'token')).rejects.toThrow('Max sessions')
  })
  it.each([
    ['restores the previous settings', 1],
    // The restore is retried: one failed restore attempt still ends on a CLI.
    ['restores the previous settings on a later attempt', 2],
    // The new start and all three restore attempts failed.
    ['reports no session', 4],
  ] as const)('a restart whose new start fails %s instead of losing the chat', async (_, failures) => {
    const { RestartFailedError } = await import('./session-restart-error')
    const first = await core.createSession(socket, 'tester', 'token', { model: 'old-model' })
    first.cliConversationId = 'conversation'
    for (let i = 0; i < failures; i++)
      h.spawn.mockImplementationOnce(() => {
        throw new Error('synthetic start failure')
      })
    const failed = await core.restartWithModel(first.id, 'new-model', socket, 'tester', 'token').catch((e) => e)
    expect(failed).toBeInstanceOf(RestartFailedError)
    expect(failed.message).toContain('synthetic start failure')
    expect(core.sessions.has(first.id)).toBe(false)
    if (failures < 4) {
      expect(failed.restored?.state).toBe('running')
      expect(core.sessions.get(failed.restored.id)).toBe(failed.restored)
      expect(failed.restored.launchConfig?.model).toBe('old-model')
    } else expect(failed.restored).toBeNull()
  })
  it('tears down registration after watcher failure and returns capacity', async () => {
    h.watcher.mockImplementationOnce(() => {
      throw new Error('watcher failed')
    })
    await expect(core.createSession(socket, 'tester', 'token')).rejects.toThrow('watcher failed')
    expect([...core.sessions.values()].every((s) => s.state === 'exiting')).toBe(true)
    await h.exits[0]
    expect(core.sessions.size).toBe(0)
    await core.createSession(socket, 'tester', 'token')
    await core.createSession(socket, 'tester', 'other')
    expect(core.sessions.size).toBe(2)
  })
  it.skipIf(process.platform !== 'linux' || process.env.BRIDGE_PTY_ACCEPTANCE !== '1')(
    'disposable Linux PTY gate: bounds real spawns and restores capacity after failure',
    async () => {
      const native = await vi.importActual<typeof import('node-pty')>('node-pty')
      const executable = path.join(h.root, 'claude')
      fs.writeFileSync(executable, '#!/bin/sh\n[ "$1" = --version ] && exit 0\nexec /bin/sleep 60\n', { mode: 0o700 })
      h.env.mockReturnValue({ PATH: h.root, HOME: h.root } as any)
      const pties: ReturnType<typeof native.spawn>[] = []
      h.spawn.mockImplementation((...args: Parameters<typeof native.spawn>) => {
        const pty = native.spawn(...args)
        pties.push(pty)
        return pty
      })
      const stop = async () => {
        await Promise.all(
          pties.splice(0).map(
            (pty) =>
              new Promise<void>((resolve) => {
                const sub = pty.onExit(() => {
                  sub.dispose()
                  resolve()
                })
                pty.kill()
              }),
          ),
        )
      }
      try {
        const results = await Promise.allSettled(
          Array.from({ length: 4 }, () =>
            core.createSession(socket, 'tester', 'token', { bearerHash: 'synthetic-hash' }),
          ),
        )
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2)
        expect(pties).toHaveLength(2)
        for (const pty of pties) expect(() => process.kill(pty.pid, 0)).not.toThrow()
        await stop()
        expect(core.sessions.size).toBe(0)
        h.settings.mockImplementationOnce(() => {
          throw new Error('synthetic settings failure')
        })
        await expect(core.createSession(socket, 'tester', 'token')).rejects.toThrow()
        expect(core.sessions.size).toBe(0)
        h.env.mockReturnValue({ PATH: h.root, HOME: h.root } as any)
        await core.createSession(socket, 'tester', 'token')
        await core.createSession(socket, 'tester', 'other')
        expect(pties).toHaveLength(2)
        await stop()
        expect(core.sessions.size).toBe(0)
      } finally {
        await stop()
      }
    },
    15_000,
  )
})
