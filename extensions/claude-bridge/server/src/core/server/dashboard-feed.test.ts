import { describe, expect, it, vi } from 'vitest'
import {
  CommandFeed,
  DashboardFanout,
  buildDashboardInit,
  dashboardRevision,
  handleCommandMessage,
  stampDashboardEvent,
  type FeedSocket,
} from './dashboard-feed'
import type { PtySession } from '../types/pty'
import type { DashboardServerFrame, EncodedFrame } from '@kamin/bridge-contracts/dashboard-wire'

const feedFrame = (seq: number) => JSON.stringify({ seq }) as EncodedFrame<DashboardServerFrame>

function session(id: string): PtySession {
  return {
    id,
    userName: 'synthetic',
    tokenId: 'tok',
    cwd: '/w',
    state: 'running',
    createdAt: new Date(0),
    lastActivityAt: new Date(0),
    mcpCallCount: 0,
    inputCount: 0,
    mcpInitialized: true,
    contextTokens: 0,
    userMessages: 0,
    assistantMessages: 0,
    totalTokens: 0,
  } as unknown as PtySession
}

function socket(): FeedSocket & { sent: unknown[] } {
  const sent: unknown[] = []
  return { readyState: 1, bufferedAmount: 0, sent, send: (json: string) => void sent.push(JSON.parse(json)) }
}

describe('dashboard snapshot and events share one revision (audit J1)', () => {
  it('numbers every event and gives the snapshot the revision it reflects', async () => {
    const live = [session('a')]
    let release!: () => void
    const persisted = vi.fn(
      () =>
        new Promise<Map<string, number>>((resolve) => {
          release = () => resolve(new Map())
        }),
    )
    const sent: { seq: number; data: { ptySessions: { id: string }[] } }[] = []
    let late: { seq: number } | undefined
    const pending = buildDashboardInit({ sessions: () => live, persisted }, (snapshot) => {
      sent.push(snapshot)
    })
    // While the database answers, one session opens and one closes.
    const created = stampDashboardEvent({ type: 'session:created', data: { sessionId: 'b' }, timestamp: 1 })
    live.splice(0, 1, session('b'))
    release()
    // Another continuation emits right after the lookup resolves.
    void Promise.resolve().then(() => {
      late = stampDashboardEvent({ type: 'session:updated', data: {}, timestamp: 1 })
    })
    await pending
    const init = sent[0]!
    // The snapshot left before that event: it is numbered after the snapshot.
    expect(late!.seq).toBe(init.seq + 1)
    expect(init.seq).toBe(created.seq)
    expect(init.data.ptySessions.map((s) => s.id)).toEqual(['b'])
    const next = stampDashboardEvent({ type: 'session:destroyed', data: { sessionId: 'b' }, timestamp: 2 })
    expect(next.seq).toBe(dashboardRevision())
    expect(next.seq).toBe(created.seq + 2)
  })
})

describe('command snapshots are computed once for all tabs (audit J2)', () => {
  it('walks the sessions once per tick, isolates a failing session and drops a refused tab', async () => {
    const snapshot = vi.fn(async (s: PtySession) => {
      if (s.id === 'bad') throw new Error('store unavailable')
      return { sessionId: s.id, commands: [] }
    })
    const feed = new CommandFeed({
      sessions: () => [session('good'), session('bad')],
      snapshot,
      allowed: async (token) => token !== 'expired',
    })
    const one = socket()
    const two = socket()
    const refused = socket()
    feed.subscribe(one, 't1')
    feed.subscribe(two, 't2')
    feed.subscribe(refused, 'expired')
    await feed.tick()
    expect(snapshot).toHaveBeenCalledTimes(2)
    const expected = {
      type: 'commands:snapshots',
      data: [
        { sessionId: 'good', commands: [] },
        { sessionId: 'bad', commands: [], error: 'store unavailable' },
      ],
    }
    expect(one.sent).toEqual([expect.objectContaining(expected)])
    expect(two.sent).toEqual([expect.objectContaining(expected)])
    expect(refused.sent).toEqual([])
    await feed.tick()
    expect(refused.sent).toEqual([])
    expect(feed.size).toBe(2)
    feed.dispose()
  })

  it('gives Stop and Output an explicit result', async () => {
    const live = session('s')
    const deps = {
      sessions: () => [live],
      allowed: async (token?: string) => token === 'ok',
      stop: vi.fn(async () => 'requested' as const),
      output: vi.fn(async () => {
        throw new Error('read failed')
      }),
    }
    const ws = socket()
    await handleCommandMessage(ws, { type: 'commands:stop', sessionId: 's', id: 'c1', token: 'ok' }, deps)
    await handleCommandMessage(ws, { type: 'commands:stop', sessionId: 'gone', id: 'c2', token: 'ok' }, deps)
    deps.stop.mockResolvedValueOnce('not_found' as never)
    await handleCommandMessage(ws, { type: 'commands:stop', sessionId: 's', id: 'c3', token: 'ok' }, deps)
    deps.stop.mockRejectedValueOnce(new Error('socket closed'))
    await handleCommandMessage(ws, { type: 'commands:stop', sessionId: 's', id: 'c4', token: 'ok' }, deps)
    await handleCommandMessage(ws, { type: 'commands:stop', sessionId: 's', id: 'c5', token: 'no' }, deps)
    await handleCommandMessage(ws, { type: 'commands:output', sessionId: 's', id: 'c6', token: 'ok' }, deps)
    expect(ws.sent.map((m) => (m as { type: string; data: unknown }).data)).toEqual([
      { sessionId: 's', id: 'c1', ok: true, outcome: 'requested' },
      { sessionId: 'gone', id: 'c2', ok: false, error: 'Session not found' },
      { sessionId: 's', id: 'c3', ok: false, outcome: 'not_found', error: 'Command not found or already finished' },
      { sessionId: 's', id: 'c4', ok: false, error: 'socket closed' },
      { sessionId: 's', id: 'c5', ok: false, error: 'Not authorized' },
      { sessionId: 's', id: 'c6', output: '', error: 'read failed' },
    ])
    expect(ws.sent.map((m) => (m as { type: string }).type)).toEqual([
      'commands:stop-result',
      'commands:stop-result',
      'commands:stop-result',
      'commands:stop-result',
      'commands:stop-result',
      'commands:output',
    ])
  })
})

describe('a dashboard that fell behind is marked and resynced (audit H41)', () => {
  it('stops sending to a lagging tab, reports it once and sends it a snapshot once it caught up', () => {
    vi.useFakeTimers()
    try {
      const resync = vi.fn()
      const lagged = vi.fn()
      let writable!: () => void
      const stop = vi.fn()
      const fanout = new DashboardFanout({
        maxBuffered: 100,
        resync,
        lagged,
        writable: (_ws, callback) => {
          writable = callback
          return stop
        },
      })
      const slow = { ...socket(), bufferedAmount: 500 }
      const fast = socket()
      fanout.send([slow, fast], feedFrame(1))
      fanout.send([slow, fast], feedFrame(2))
      expect(fast.sent).toEqual([{ seq: 1 }, { seq: 2 }])
      expect(slow.sent).toEqual([])
      expect(lagged).toHaveBeenCalledTimes(1)
      // Caught up, with no further event to reveal the gap.
      slow.bufferedAmount = 0
      expect(vi.getTimerCount()).toBe(0)
      writable()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(resync).toHaveBeenCalledTimes(1)
      expect(resync).toHaveBeenCalledWith(slow)
      fanout.send([slow, fast], feedFrame(3))
      expect(slow.sent).toEqual([{ seq: 3 }])
      vi.advanceTimersByTime(500)
      expect(resync).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

it('resumes command snapshots on a write completion without another command event', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  let writable!: () => void
  const snapshot = vi.fn(async () => ({ sessionId: 's', commands: [] }))
  const feed = new CommandFeed({
    sessions: () => [session('s')],
    snapshot,
    allowed: async () => true,
    writable: (_ws, callback) => {
      writable = callback
      return stop
    },
  })
  try {
    const slow = { ...socket(), bufferedAmount: 2 * 1024 * 1024 }
    feed.subscribe(slow, 't')
    await feed.tick()
    expect(snapshot).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    slow.bufferedAmount = 0
    writable()
    await feed.tick()
    expect(snapshot).toHaveBeenCalledTimes(1)
    expect(slow.sent).toHaveLength(1)
    expect(stop).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(snapshot).toHaveBeenCalledTimes(1)
  } finally {
    feed.dispose()
    vi.useRealTimers()
  }
})
