import { testDirectorySync } from '../../../test-support/test-directory.mts'
// Settings-folder lifecycle through the session core (audit B1, B4, B5), with a
// fake engine whose PTY exits only when told to.
import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from '../types/pty'

const h = vi.hoisted(() => ({
  root: '',
  launches: [] as EngineLaunch[],
  /** ms until a killed PTY reports its exit; null: never. */
  exitAfterMs: 0 as number | null,
  /** Models whose start fails; a number fails that many times, then starts. */
  failing: new Map<string, number>(),
  order: [] as string[],
}))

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
    changeSettings: async () => ({ kind: 'refused', reason: 'n/a' }),
    hasNativeConversation: () => false,
    async launch(launch) {
      h.launches.push(launch)
      const model = launch.config.model ?? ''
      const left = h.failing.get(model)
      if (left !== undefined && left !== 0) {
        h.failing.set(model, left - 1)
        // Like the Claude driver: a failed start removes only a folder it made.
        fs.mkdirSync(launch.settingsDir, { recursive: true })
        if (launch.ownsSettingsDir) launch.host.cleanupSessionDir(launch.settingsDir)
        throw new Error(`cannot start ${model}`)
      }
      fs.mkdirSync(launch.settingsDir, { recursive: true })
      const listeners: ((e: { exitCode: number }) => void)[] = []
      let exited = false
      const exit = () => {
        if (exited) return
        exited = true
        h.order.push(`exit:${launch.sessionId}`)
        for (const l of listeners) l({ exitCode: 0 })
        launch.host.finalizeExit(launch.sessionId, 0)
      }
      const session = {
        id: launch.sessionId,
        ws: launch.ws,
        userName: launch.userName,
        tokenId: launch.tokenId,
        settingsDir: launch.settingsDir,
        cwd: launch.config.cwd ?? '',
        model: launch.config.model,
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
        launchConfig: { ...launch.config, carryRegistrations: undefined },
        segmentPump: {
          stop: () => h.order.push(`flush:${launch.sessionId}:${fs.existsSync(launch.settingsDir)}`),
        },
        pty: {
          pid: 0,
          kill: () => {
            if (h.exitAfterMs !== null) setTimeout(exit, h.exitAfterMs)
          },
          onExit: (l: (e: { exitCode: number }) => void) => {
            listeners.push(l)
            return { dispose: () => listeners.splice(listeners.indexOf(l), 1) }
          },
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

let core: typeof import('./session-core')
const socket = { readyState: 1, send: vi.fn(), close: vi.fn() } as any

beforeEach(async () => {
  h.root = testDirectorySync(path.join(os.tmpdir(), 'folder-life-'))
  h.launches.length = 0
  h.exitAfterMs = 0
  h.failing.clear()
  h.order.length = 0
  core = await import('./session-core')
})

afterEach(() => {
  core.sessions.clear()
  fs.rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('shutdown (audit B1)', () => {
  it('copies the last lines after the CLI exited and keeps every settings folder, as a normal exit does', async () => {
    h.exitAfterMs = 50
    // What each engine keeps in its folder to resume: Antigravity's transcript
    // pointer, a Claude and a Codex chat's own files.
    const kept = ['.bridge-agy-transcript-agy-1.json', 'claude-settings.json', 'codex-thread.json']
    const live = []
    for (const name of kept) {
      const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/w' })
      fs.writeFileSync(path.join(session.settingsDir, name), '{}')
      live.push({ session, name })
    }
    await core.shutdownAll()
    for (const { session } of live) expect(h.order).toContain(`flush:${session.id}:true`)
    for (const { session } of live)
      expect(h.order.indexOf(`exit:${session.id}`)).toBeLessThan(h.order.indexOf(`flush:${session.id}:true`))
    for (const { session, name } of live) expect(fs.existsSync(path.join(session.settingsDir, name))).toBe(true)
    expect(core.sessions.size).toBe(0)
  })

  it('is bounded when a CLI never reports its exit', async () => {
    h.exitAfterMs = null
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never })
    const started = Date.now()
    await core.shutdownAll()
    expect(Date.now() - started).toBeLessThan(6_000)
    expect(fs.existsSync(session.settingsDir)).toBe(true)
  }, 10_000)

  it('still removes the folder a failed launch created itself', async () => {
    h.failing.set('broken', 1)
    await expect(
      core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, model: 'broken' }),
    ).rejects.toThrow('cannot start broken')
    const launch = h.launches.at(-1)!
    expect(launch.ownsSettingsDir).toBe(true)
    expect(fs.existsSync(launch.settingsDir)).toBe(false)
  })
})

describe('launch folder ownership (audit B4)', () => {
  it('gives the launch ownership only of a folder this attempt creates', async () => {
    await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/w' })
    expect(h.launches[0]!.ownsSettingsDir).toBe(true)
    const existing = path.join(h.root, 'segments', 'seg-1')
    fs.mkdirSync(existing, { recursive: true })
    await core.createSession(socket, 'alice', 'tid-a', {
      engine: 'fake' as never,
      segmentStart: { settingsDir: existing },
    })
    expect(h.launches[1]!.ownsSettingsDir).toBe(false)
  })
})

describe('settings restart (audit B5)', () => {
  it('keeps the chat on a CLI when the new start fails and the first restore attempt too', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, model: 'good' })
    h.failing.set('bad', Infinity)
    h.failing.set('good', 1)
    const error = await core
      .restartWithSettings(session.id, { model: 'bad', effort: null }, socket, 'alice', 'tid-a')
      .catch((e: unknown) => e)
    const { RestartFailedError } = await import('./session-restart-error')
    expect(error).toBeInstanceOf(RestartFailedError)
    const restored = (error as InstanceType<typeof RestartFailedError>).restored
    expect(restored).not.toBeNull()
    expect(restored!.model).toBe('good')
    expect(core.sessions.get(restored!.id)).toBe(restored)
  })
})
