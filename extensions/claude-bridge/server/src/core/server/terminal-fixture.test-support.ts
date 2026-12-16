import { EventEmitter } from 'node:events'
import { afterEach, expect, vi } from 'vitest'
import { type Server } from 'node:http'

const mocks = vi.hoisted(() => ({
  route: null as any,
  spawn: vi.fn(),
  release: vi.fn(async () => {}),
  acquire: vi.fn(),
}))
vi.mock('./ws', () => ({
  registerWsRoute: (_path: string, wss: unknown) => {
    mocks.route = wss
  },
}))
vi.mock('node-pty', () => ({ spawn: mocks.spawn }))
vi.mock('../codex/codex-runtime', () => ({
  codexRuntime: () => ({ home: '/bridge/account', acquireTerminal: mocks.acquire }),
}))
// The host's real launcher (for example node + codex.js on Windows) would prefix the argv under test.
vi.mock('../codex/binary', () => ({ resolveCodexCommand: () => ({ command: 'codex', args: [] }) }))
import { attachTerminalWebSocket, cleanupTerminal } from './terminal'

afterEach(() => {
  cleanupTerminal()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

export { mocks }

export async function connect(query = '') {
  const process = new EventEmitter()
  const pty = {
    kill: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    onData: (fn: (...args: any[]) => void) => process.on('data', fn),
    onExit: (fn: (...args: any[]) => void) => process.on('exit', fn),
  }
  mocks.spawn.mockReturnValue(pty)
  mocks.acquire.mockResolvedValue(mocks.release)
  const ws = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, send: vi.fn(), close: vi.fn() })
  attachTerminalWebSocket(null as unknown as Server)
  mocks.route.emit('connection', ws, { url: `/ws/terminal${query}` })
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce())
  return { ws, pty, process }
}
