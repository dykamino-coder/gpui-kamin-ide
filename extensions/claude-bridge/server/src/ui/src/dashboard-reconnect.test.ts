import { afterEach, expect, it, vi } from 'vitest'
import { SingleDashboard } from './SingleDashboard'
import { wsClient } from './services/ws-client'
import { api } from './services/api-client'
import { ptySessions } from './signals/server'
import { createPoll, type PollState } from './services/dashboard-poll'

let cleanup: () => void
vi.mock('preact/compat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('preact/compat')>()),
  useEffect: (run: () => () => void) => {
    cleanup = run()
  },
}))
vi.mock('./router', () => ({}))
vi.mock('./signals/ui', () => ({ selectedTokenId: { value: null } }))
vi.mock('./signals/users-column', () => ({ usersInColumn: { value: true } }))
vi.mock('./services/shown-poll', () => ({ pollWhileShown: () => () => {} }))

class Socket {
  static current: Socket
  onmessage?: (event: { data: string }) => void
  constructor() {
    Socket.current = this
  }
  close() {}
  static push(type: string, seq: number, data: unknown) {
    Socket.current.onmessage?.({ data: JSON.stringify({ type, seq, data }) })
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
afterEach(() => {
  cleanup?.()
  wsClient.disconnect()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('discards a pending dashboard list when a restarted server begins a new sequence', async () => {
  vi.stubGlobal('WebSocket', Socket)
  vi.spyOn(api, 'getStatus').mockImplementation(() => new Promise(() => {}))
  let finish!: (data: Awaited<ReturnType<typeof api.getSessions>>) => void
  vi.spyOn(api, 'getSessions')
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done
        }),
    )
    .mockImplementation(() => new Promise(() => {}))
  wsClient.connect('ws://example.invalid')
  Socket.push('init', 88, { stats: {}, ptySessions: [] })
  SingleDashboard()
  wsClient.connect('ws://example.invalid')
  Socket.push('init', 0, { stats: {}, ptySessions: [] })
  finish({
    sessions: [
      {
        id: 'closed',
        userName: 'fixture',
        cwd: '',
        state: 'running',
        createdAt: '',
        lastActivityAt: '',
        mcpCallCount: 0,
      },
    ],
    revision: 90,
  })
  await flush()
  Socket.push('session:created', 1, { sessionId: 'new', userName: 'fixture' })
  expect(ptySessions.value.map((row) => row.id)).toEqual(['new'])
})

it('a stale success cannot erase a more recent failure or report a false time of success', async () => {
  let now = 0
  let finish!: (data: string) => void
  const old = new Promise<string>((done) => {
    finish = done
  })
  const status = { value: { lastSuccessAt: null, error: null } as PollState }
  const poll = createPoll(() => (now ? Promise.reject(new Error('unavailable')) : old), vi.fn(), status, {
    now: () => now,
  })
  poll()
  now = 31_000
  poll()
  await flush()
  finish('outdated')
  await flush()
  expect(status.value).toEqual({ lastSuccessAt: null, error: 'unavailable' })
})
