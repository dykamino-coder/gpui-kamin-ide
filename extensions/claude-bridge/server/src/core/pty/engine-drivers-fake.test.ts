import { testDirectorySync } from '../../../test-support/test-directory.mts'
// Same polyfill the entry point loads (the real drivers pull in the proxy).
import 'reflect-metadata'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from '../types/pty'

// A third engine "fake", known only to the registry and the engine id reader
// (mocks), is created, registered (with its engine named by the core) and
// stopped through the session core; it declares no native resume, so a
// resume is refused before its driver is called. Other paths (switch,
// restart, hibernation, WS handling) are not exercised here.
const h = vi.hoisted(() => ({ root: '', launches: [] as EngineLaunch[], killed: [] as string[] }))

vi.mock('os', async (original) => {
  const real = await original<typeof import('os')>()
  return { ...real, default: { ...real, homedir: () => h.root }, homedir: () => h.root }
})
vi.mock('./session-settings', async (original) => ({
  ...(await original<typeof import('./session-settings')>()),
  get SESSIONS_BASE() {
    return path.join(h.root, 'sessions')
  },
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('../engine/engines', async (original) => {
  const real = await original<typeof import('../engine/engines')>()
  return {
    ...real,
    engineOrLegacy: (v: unknown) => (v === 'fake' ? 'fake' : real.engineOrLegacy(v)),
    engineDescriptor: (v: Parameters<typeof real.engineDescriptor>[0]) =>
      v === ('fake' as never) ? { ...real.engineDescriptor('claude'), id: 'fake' } : real.engineDescriptor(v),
  }
})
vi.mock('./engine-drivers', async (original) => {
  const real = await original<typeof import('./engine-drivers')>()
  const fake: EngineDriver = {
    id: 'fake' as never,
    firstPrompt: null,
    resume: 'unsupported',
    switchEffort: () => undefined,
    changeSettings: async () => ({ kind: 'refused', reason: 'The fake engine keeps its settings' }),
    // Its native conversation is never written: a restart starts afresh.
    hasNativeConversation: () => false,
    async launch(launch) {
      h.launches.push(launch)
      const session = {
        id: launch.sessionId,
        ws: launch.ws,
        userName: launch.userName,
        tokenId: launch.tokenId,
        settingsDir: launch.settingsDir,
        // No `engine` here: the core names it on registration.
        cwd: launch.config.cwd ?? '',
        state: 'running',
        createdAt: new Date(),
        lastActivityAt: new Date(),
        childSessions: [],
        pendingElicitations: new Map(),
        mcpLog: [],
        registeredTools: [],
        registeredResources: [],
        registeredResourceTemplates: [],
        registeredPrompts: [],
        cliConversationId: null,
        bearerHash: launch.config.bearerHash,
        launchConfig: { ...launch.config, carryRegistrations: undefined },
        pty: {
          pid: 0,
          kill: () => {
            h.killed.push(launch.sessionId)
            queueMicrotask(() => launch.host.finalizeExit(launch.sessionId, 0))
          },
          onExit: () => ({ dispose() {} }),
          write() {},
          resize() {},
        },
      } as unknown as PtySession
      launch.host.register(session)
      return session
    },
  }
  return {
    engineDriver: (engine: string) => (engine === 'fake' ? fake : real.engineDriver(engine as never)),
    engineDrivers: () => [...real.engineDrivers(), fake],
  }
})

// Дом и граф драйверов принадлежат файлу и готовы до timed hooks.
h.root = testDirectorySync(path.join(os.tmpdir(), 'fake-engine-'))
const core = await import('./session-core')
const { eventBus } = await import('../events/bus')
const socket = { readyState: 1, send: vi.fn(), close: vi.fn() } as any

beforeEach(() => {
  h.launches.length = 0
  h.killed.length = 0
})

afterEach(() => {
  core.sessions.clear()
})
afterAll(() => {
  fs.rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('a third engine through the driver registry', () => {
  it('starts Antigravity disabled until an administrator enables it, before spawning its CLI', async () => {
    await expect(core.createSession(socket, 'alice', 'tid-a', { engine: 'antigravity' })).rejects.toThrow(
      'disabled by the administrator',
    )
    expect(core.sessions.size).toBe(0)
  })

  it('refuses a disabled engine before calling its driver', async () => {
    const enablement = await import('../engine/engine-enablement')
    const enabled = vi.spyOn(enablement, 'engineEnabled').mockReturnValueOnce(false)
    try {
      await expect(
        core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/work' }),
      ).rejects.toThrow('disabled by the administrator')
      expect(h.launches).toHaveLength(0)
      expect(core.sessions.size).toBe(0)
    } finally {
      enabled.mockRestore()
    }
  })

  it('is created, registered and stopped through the core', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/work' })
    expect(h.launches).toHaveLength(1)
    const launch = h.launches[0]!
    expect(launch.config.resumeConversationId).toBeUndefined()
    expect(launch.settingsDir.startsWith(path.join(h.root, 'sessions', 'tid-a-'))).toBe(true)
    expect(launch.settingsDirSource).toBe('fresh')
    expect(core.sessions.get(session.id)).toBe(session)
    expect(session.engine).toBe('fake')
    expect(core.countUserSessions('tid-a')).toBe(1)
    const destroyed = new Promise<void>((resolve) => {
      const unsubscribe = eventBus.on('session:destroyed', ({ data }) => {
        if ((data as { sessionId: string }).sessionId !== session.id) return
        unsubscribe()
        resolve()
      })
    })
    core.destroySession(session.id, 'explicit_end')
    expect(h.killed).toEqual([session.id])
    await destroyed
    expect(core.sessions.has(session.id)).toBe(false)
  })

  it('refuses a resume before calling the driver', async () => {
    const settingsDir = path.join(h.root, 'sessions', 'tid-a', 'chat')
    fs.mkdirSync(settingsDir, { recursive: true })
    await expect(
      core.createSession(socket, 'alice', 'tid-a', {
        engine: 'fake' as never,
        reuseSettingsDir: settingsDir,
        resumeConversationId: '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59',
      }),
    ).rejects.toThrow('The fake engine cannot resume a conversation')
    expect(h.launches).toHaveLength(0)
    expect(core.sessions.size).toBe(0)
  })

  it('keeps an unsupported native session alive when a restart is requested', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never })
    session.cliConversationId = '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59'
    await expect(core.restartWithModel(session.id, 'another-model', socket, 'alice', 'tid-a')).rejects.toThrow(
      'cannot resume',
    )
    await expect(core.restartWithEffort(session.id, 'high', socket, 'alice', 'tid-a')).rejects.toThrow('cannot resume')
    expect(h.killed).toHaveLength(0)
    expect(core.sessions.get(session.id)).toBe(session)
  })

  it('restarts a chat its engine never wrote afresh, on the same engine, with the new settings', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', {
      engine: 'fake' as never,
      cwd: '/work',
      basePrompt: 'Standing rules',
      bearerHash: 'bearer-hash',
    })
    // Named by the CLI's start, before any turn wrote the conversation.
    session.cliConversationId = '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59'
    // The client registered its tools once, at create; the fresh start keeps them.
    const tool = { name: 'ClientLookup', description: 'Client lookup', inputSchema: { type: 'object' as const } }
    session.registeredTools.push(tool)
    const next = await core.restartWithSettings(
      session.id,
      { model: 'another-model', effort: 'low' },
      socket,
      'alice',
      'tid-a',
    )
    expect(h.killed).toEqual([session.id])
    expect(next.engine).toBe('fake')
    expect(h.launches[1]!.config).toMatchObject({ engine: 'fake', model: 'another-model', effort: 'low', cwd: '/work' })
    expect(h.launches[1]!.config.resumeConversationId).toBeUndefined()
    expect(h.launches[1]!.config).toMatchObject({ basePrompt: 'Standing rules', bearerHash: 'bearer-hash' })
    expect(h.launches[1]!.config.carryRegistrations?.registeredTools).toEqual([tool])
  })
})
