// Same polyfill the entry point loads (the real drivers pull in the proxy).
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { EngineDriver, EngineLaunch } from './engine-driver'

// A third engine "fake", known only to the registry and the engine id reader.
// The sessions core, its folders and the other engines are real.

const h = vi.hoisted(() => ({
  root: '',
  launches: [] as EngineLaunch[],
  /** What the CLI of a started session is; the test says it. */
  start: undefined as unknown as (launch: EngineLaunch) => PtySession,
}))
export { h }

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
      const session = h.start(launch)
      launch.host.register(session)
      return session
    },
  }
  return {
    engineDriver: (engine: string) => (engine === 'fake' ? fake : real.engineDriver(engine as never)),
    engineDrivers: () => [...real.engineDrivers(), fake],
  }
})

/** What a driver registers. No `engine` here: the core names it. */
export const launched = ({ config, ...launch }: EngineLaunch, extra: object): PtySession =>
  ({
    id: launch.sessionId,
    ws: launch.ws,
    userName: launch.userName,
    tokenId: launch.tokenId,
    settingsDir: launch.settingsDir,
    cwd: config.cwd ?? '',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    childSessions: [],
    pendingElicitations: new Map(),
    mcpLog: [],
    registeredTools: config.carryRegistrations?.registeredTools ?? [],
    registeredResources: config.carryRegistrations?.registeredResources ?? [],
    registeredResourceTemplates: config.carryRegistrations?.registeredResourceTemplates ?? [],
    registeredPrompts: config.carryRegistrations?.registeredPrompts ?? [],
    cliConversationId: null,
    launchConfig: { ...config, carryRegistrations: undefined },
    ...extra,
  }) as unknown as PtySession

export let core: typeof import('./session-core')
type Socket = Parameters<typeof core.createSession>[0]
export const socket = { readyState: 1, send: vi.fn(), close: vi.fn() } as unknown as Socket

beforeEach(async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-engine-'))
  h.launches.length = 0
  core = await import('./session-core')
})
afterEach(() => {
  core.sessions.clear()
  fs.rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
