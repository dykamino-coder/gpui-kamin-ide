import { afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const h = vi.hoisted(() => ({
  root: '',
  spawn: vi.fn(),
  settings: vi.fn(),
  sync: vi.fn(),
  watcher: vi.fn(),
  env: vi.fn(() => ({})),
  stream: vi.fn(async () => ({ enabled: false })),
  room: vi.fn(),
  delivery: vi.fn(),
}))
export { h }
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
  startMcpTaskDelivery: h.delivery,
  drainMcpTasks: vi.fn(async () => undefined),
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false, working: async () => [] },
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
vi.mock('./session-plugin-generation', () => ({ linkSessionPlugins: vi.fn(async () => undefined) }))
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
export let core: typeof import('./session-core')
export async function reloadCore() {
  core = await import('./session-core')
}
export const socket = { readyState: 1, send: vi.fn() } as any
export const restart = (id: string, model: string) =>
  core.restartWithSettings(id, { model, effort: null }, socket, 'tester', 'token')
beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('BRIDGE_MAX_SESSIONS', '2')
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'admission-test-'))
  h.spawn.mockReset().mockImplementation(() => {
    const exits = new Set<(event: { exitCode: number }) => void>()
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
        }),
      ),
    }
  })
  h.settings.mockReset().mockReturnValue('{}')
  h.sync.mockReset()
  h.watcher.mockReset()
  h.delivery.mockReset()
  h.env.mockReset().mockReturnValue({})
  h.stream.mockReset().mockResolvedValue({ enabled: false })
  await reloadCore()
})

afterEach(() => {
  for (const session of core?.sessions.values() ?? []) {
    if (session.pty && !vi.isMockFunction(session.pty.kill)) session.pty.kill()
  }
  core?.sessions.clear()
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
