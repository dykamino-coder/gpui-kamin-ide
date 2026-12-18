import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wsClient } from './ws-client'
import {
  cachedAccount,
  codexAccountEventAt,
  feedWireRefusal,
  isConnected,
  terminalSessions,
  ptySessions,
} from '../signals/server'
import { WIRE, agreeWire } from '@kamin/bridge-contracts/wire-versions'

// Server CI installs only server dependencies, not the dashboard.
// This transport fixture needs mutable values, not Preact rendering.
vi.mock('../signals/server', () => ({
  serverHealth: { value: null },
  healthCheckedAt: { value: null },
  serverStats: { value: null },
  isConnected: { value: false },
  feedWireRefusal: { value: null },
  terminalSessions: { value: 0 },
  ptySessions: { value: [] },
  cachedAccount: { value: null },
  accountCheckedAt: { value: null },
  cachedUsage: { value: null },
  codexAccountEventAt: { value: 0 },
}))
vi.mock('../signals/auth', () => ({ getSessionToken: () => 'synthetic-token' }))
vi.mock('../signals/commands', () => ({ commandSnapshots: { value: [] }, commandOutput: { value: null } }))
vi.mock('../signals/requests', () => ({
  addRequest: vi.fn(),
  updateRequest: vi.fn(),
  addError: vi.fn(),
  seedErrors: vi.fn(),
}))

class Socket {
  static OPEN = 1
  static instances: Socket[] = []
  static fail = false
  readyState = 1
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  send = vi.fn()
  constructor(public url: string) {
    if (Socket.fail) throw new Error('construction failed')
    Socket.instances.push(this)
  }
  close() {
    this.readyState = 3
    // Browsers dispatch close asynchronously, after logout cleanup has returned.
    setTimeout(() => this.onclose?.(), 0)
  }
  message(count: number) {
    this.onmessage?.({ data: JSON.stringify({ type: 'terminal:sessions', data: { count } }) })
  }
}

describe('dashboard socket lifecycle (INC-2026-0014)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    Socket.instances = []
    Socket.fail = false
    terminalSessions.value = 0
  })
  afterEach(() => {
    wsClient.disconnect()
    wsClient.onReconnect = null
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const latest = () => Socket.instances[Socket.instances.length - 1]!

  it('keeps the engine and identity of new sessions and patches live counters', () => {
    ptySessions.value = []
    wsClient.connect('ws://synthetic/first')
    latest().onopen?.()
    const push = (type: string, data: unknown) => latest().onmessage?.({ data: JSON.stringify({ type, data }) })
    push('session:created', { sessionId: 'codex-1', tokenId: 'identity-1', userName: 'Same name', engine: 'codex' })
    expect(ptySessions.value[0]).toMatchObject({ engine: 'codex', tokenId: 'identity-1' })
    push('session:updated', {
      sessionId: 'codex-1',
      userMessages: 2,
      assistantMessages: 3,
      contextTokens: 4000,
      totalTokens: 5000,
    })
    expect(ptySessions.value[0]).toMatchObject({
      userMessages: 2,
      assistantMessages: 3,
      contextTokens: 4000,
      totalTokens: 5000,
    })
    push('session:updated', { sessionId: 'codex-1', userMessages: 0 })
    expect(ptySessions.value[0]).toMatchObject({ userMessages: 0, totalTokens: 5000 })
  })

  it('does not reconnect after delayed intentional close', () => {
    wsClient.connect('ws://synthetic/first')
    latest().onopen?.()
    wsClient.disconnect()
    vi.advanceTimersByTime(9000)
    expect(Socket.instances).toHaveLength(1)
    expect(isConnected.value).toBe(false)
  })

  it('cancels a pending retry on stop', () => {
    wsClient.connect('ws://synthetic/first')
    latest().onclose?.()
    wsClient.disconnect()
    vi.advanceTimersByTime(9000)
    expect(Socket.instances).toHaveLength(1)
  })

  it('ignores old open/message/error/close after logout and login', () => {
    wsClient.connect('ws://synthetic/first')
    const old = latest()
    wsClient.disconnect()
    wsClient.connect('ws://synthetic/second')
    old.onopen?.()
    expect(isConnected.value).toBe(false)
    latest().onopen?.()
    latest().message(7)
    old.message(99)
    old.onerror?.()
    old.onclose?.()
    vi.advanceTimersByTime(9000)
    expect(isConnected.value).toBe(true)
    expect(terminalSessions.value).toBe(7)
    expect(Socket.instances).toHaveLength(2)
  })

  it('repeated connect replaces the previous socket and cancels its retry', () => {
    wsClient.connect('ws://synthetic/first')
    const old = latest()
    old.onclose?.()
    wsClient.connect('ws://synthetic/second')
    latest().onopen?.()
    vi.advanceTimersByTime(9000)
    wsClient.send({ type: 'synthetic' })
    expect(Socket.instances).toHaveLength(2)
    expect(latest().send).toHaveBeenCalledWith(
      JSON.stringify({ type: 'commands:subscribe', token: 'synthetic-token', wire: WIRE.dashboard }),
    )
    expect(latest().send).toHaveBeenCalledWith(JSON.stringify({ type: 'synthetic' }))
    expect(old.send).not.toHaveBeenCalled()
  })

  it('keeps one retry for unexpected close and rejects callbacks from the replaced socket', () => {
    wsClient.connect('ws://synthetic/first')
    const old = latest()
    old.onclose?.()
    old.onclose?.()
    vi.advanceTimersByTime(3000)
    latest().onopen?.()
    latest().message(3)
    old.onerror?.()
    old.message(99)
    old.onclose?.()
    vi.advanceTimersByTime(9000)
    expect(Socket.instances).toHaveLength(2)
    expect(terminalSessions.value).toBe(3)
    expect(isConnected.value).toBe(true)
  })

  it('cancels construction-failure retry on stop and can connect later', () => {
    Socket.fail = true
    wsClient.connect('ws://synthetic/first')
    wsClient.disconnect()
    Socket.fail = false
    vi.advanceTimersByTime(9000)
    expect(Socket.instances).toHaveLength(0)
    wsClient.connect('ws://synthetic/second')
    expect(Socket.instances).toHaveLength(1)
  })

  it('asks for a full snapshot after a gap in the event sequence', () => {
    ptySessions.value = []
    wsClient.connect('ws://synthetic/first')
    latest().onopen?.()
    const push = (msg: unknown) => latest().onmessage?.({ data: JSON.stringify(msg) })
    push({ type: 'init', seq: 10, data: { stats: {}, ptySessions: [] } })
    push({ type: 'terminal:sessions', seq: 11, data: { count: 1 } })
    expect(latest().send).not.toHaveBeenCalledWith(JSON.stringify({ type: 'dashboard:resync' }))
    // 12 and 13 were dropped for a slow socket: the list may miss a session.
    push({ type: 'terminal:sessions', seq: 14, data: { count: 2 } })
    expect(latest().send).toHaveBeenCalledWith(JSON.stringify({ type: 'dashboard:resync' }))
    // One request until the snapshot arrives.
    push({ type: 'terminal:sessions', seq: 16, data: { count: 2 } })
    expect(latest().send.mock.calls.filter(([m]) => m === JSON.stringify({ type: 'dashboard:resync' }))).toHaveLength(1)
    push({
      type: 'init',
      seq: 20,
      data: { stats: {}, ptySessions: [{ id: 'live', userName: 'u', cwd: '', state: 'running' }] },
    })
    expect(ptySessions.value.map((p) => p.id)).toEqual(['live'])
    push({ type: 'terminal:sessions', seq: 21, data: { count: 1 } })
    expect(latest().send.mock.calls.filter(([m]) => m === JSON.stringify({ type: 'dashboard:resync' }))).toHaveLength(1)
  })

  it('never lets an event older than the shown list change its membership', () => {
    ptySessions.value = []
    wsClient.connect('ws://synthetic/first')
    latest().onopen?.()
    const push = (msg: unknown) => latest().onmessage?.({ data: JSON.stringify(msg) })
    push({ type: 'init', seq: 5, data: { stats: {}, ptySessions: [] } })
    push({ type: 'session:created', seq: 6, data: { sessionId: 'a', userName: 'u' } })
    // A repeated creation replaces the row instead of adding a second one.
    push({ type: 'session:created', seq: 7, data: { sessionId: 'a', userName: 'u2' } })
    expect(ptySessions.value.map((p) => [p.id, p.userName])).toEqual([['a', 'u2']])
    // The HTTP list at revision 9 already knows a closed and b open.
    wsClient.reconcileSessions(
      [{ id: 'b', userName: 'u', cwd: '', state: 'running', createdAt: '', lastActivityAt: '', mcpCallCount: 0 }],
      9,
    )
    expect(ptySessions.value.map((p) => p.id)).toEqual(['b'])
    // Events up to 9 are already in that list and must not bring a back.
    push({ type: 'session:created', seq: 8, data: { sessionId: 'a', userName: 'u' } })
    push({ type: 'session:destroyed', seq: 9, data: { sessionId: 'b' } })
    expect(ptySessions.value.map((p) => p.id)).toEqual(['b'])
    push({ type: 'session:destroyed', seq: 10, data: { sessionId: 'b' } })
    expect(ptySessions.value.map((p) => p.id)).toEqual([])
    // An HTTP answer older than what is shown changes counters only.
    wsClient.reconcileSessions(
      [{ id: 'b', userName: 'u', cwd: '', state: 'running', createdAt: '', lastActivityAt: '', mcpCallCount: 3 }],
      9,
    )
    expect(ptySessions.value).toEqual([])
  })

  it('routes codex account:updated to the ChatGPT card without replacing the Claude account', () => {
    const claude = { email: 'synthetic@example.test', subscriptionType: 'max' }
    cachedAccount.value = claude as never
    codexAccountEventAt.value = 0
    wsClient.connect('ws://synthetic/first')
    latest().onopen?.()
    const push = (data: unknown) => latest().onmessage?.({ data: JSON.stringify({ type: 'account:updated', data }) })
    push({ engine: 'codex', loggedIn: true })
    expect(cachedAccount.value).toBe(claude)
    expect(codexAccountEventAt.value).toBeGreaterThan(0)
    push({ email: 'other@example.test' })
    expect(cachedAccount.value).toEqual({ email: 'other@example.test' })
  })

  it('refreshes the ChatGPT card on the dedicated codex event', () => {
    const claude = { email: 'synthetic@example.test' }
    cachedAccount.value = claude as never
    codexAccountEventAt.value = 0
    wsClient.connect('ws://synthetic/first')
    latest().onopen?.()
    latest().onmessage?.({
      data: JSON.stringify({ type: 'codex:account-updated', data: { engine: 'codex', loggedIn: false } }),
    })
    expect(codexAccountEventAt.value).toBeGreaterThan(0)
    expect(cachedAccount.value).toBe(claude)
  })
})

describe('dashboard feed wire', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    Socket.instances = []
    feedWireRefusal.value = null
  })
  afterEach(() => {
    wsClient.disconnect()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const latest = () => Socket.instances[Socket.instances.length - 1]!
  const push = (frame: unknown) => latest().onmessage?.({ data: JSON.stringify(frame) })

  it('names its wire when it subscribes and reads a 1.0.182 snapshot without one as wire 1', () => {
    wsClient.connect('ws://synthetic/feed')
    latest().onopen?.()
    expect(JSON.parse(latest().send.mock.calls[0]![0])).toMatchObject({
      type: 'commands:subscribe',
      wire: WIRE.dashboard,
    })
    push({ type: 'init', seq: 1, data: { stats: {} }, timestamp: 1 })
    expect(feedWireRefusal.value).toBeNull()
    expect(isConnected.value).toBe(true)
  })

  it.each([
    [
      'a snapshot of a wire it does not speak',
      { type: 'init', seq: 1, data: {}, timestamp: 1, wire: WIRE.dashboard + 1 },
    ],
    [
      'the server refusing its wire',
      { type: 'wire-refused', refusal: (agreeWire('dashboard', 0) as { refusal: unknown }).refusal, timestamp: 1 },
    ],
  ])('stops for good and shows why on %s', (_case, frame) => {
    wsClient.connect('ws://synthetic/feed')
    latest().onopen?.()
    push(frame)
    expect(feedWireRefusal.value).toMatchObject({ kind: 'wire-refused', channel: 'dashboard' })
    expect(feedWireRefusal.value!.message).toMatch(/dashboard wire .* Update the older side/)
    expect(isConnected.value).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(Socket.instances).toHaveLength(1)
  })
})
