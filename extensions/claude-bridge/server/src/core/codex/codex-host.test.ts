import { afterEach, describe, expect, it, vi } from 'vitest'
import { GATE_TRACE, loadTrace, threadByPrompt } from './fixtures/load'
import { FakeCodexProcess, flush } from './fixtures/fake-process'
import { answerServerRequest, CodexHost, CodexHostRegistry, type ThreadSink } from './codex-host'
import { JsonRpcError, METHOD_NOT_FOUND } from './jsonrpc'

function sink() {
  const seen: Array<{ method: string; params: any; at: unknown }> = []
  const exits: unknown[] = []
  const gaps: number[] = []
  const s: ThreadSink = {
    onNotification: (method, params, at) => seen.push({ method, params, at }),
    onExit: (exit) => exits.push(exit),
    onGap: (dropped: number) => gaps.push(dropped),
  }
  return { s, seen, exits, gaps }
}

afterEach(() => vi.useRealTimers())

describe('app-server replaced after an outside sign-in change', () => {
  it('gives new threads a new app-server at once and closes the old one after its last thread', async () => {
    const registry = new CodexHostRegistry(async () => new CodexHost(new FakeCodexProcess()))
    const old = await registry.acquire('/bridge-home')
    const detach = old.attach('active', sink().s)
    registry.replace('/bridge-home', 10)
    const next = await registry.acquire('/bridge-home')
    expect(next).not.toBe(old)
    // The running chat is not interrupted.
    expect(old.alive).toBe(true)
    expect(old.replaced).toBe(true)
    // Its thread is still owned: a resume on the new app-server is refused as busy.
    expect(next.isAttached('active')).toBe(true)
    detach()
    expect(next.isAttached('active')).toBe(false)
    await vi.waitFor(() => expect(old.alive).toBe(false))
    expect(await registry.acquire('/bridge-home')).toBe(next)
    await registry.closeAll()
  })
  it('keeps a replaced app-server a caller got just before the replacement until it is done', async () => {
    const registry = new CodexHostRegistry(async () => new CodexHost(new FakeCodexProcess()))
    const old = await registry.acquire('/bridge-home')
    // No thread yet: the caller is between acquire and thread/start.
    registry.replace('/bridge-home', 50)
    await flush()
    const detach = old.attach('late', sink().s)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(old.alive).toBe(true)
    detach()
    await vi.waitFor(() => expect(old.alive).toBe(false))
    await registry.closeAll()
  })
  it('ignores a home with no app-server yet', async () => {
    const start = vi.fn(async () => new CodexHost(new FakeCodexProcess()))
    const registry = new CodexHostRegistry(start)
    registry.replace('/bridge-home')
    const host = await registry.acquire('/bridge-home')
    expect(await registry.acquire('/bridge-home')).toBe(host)
    expect(start).toHaveBeenCalledOnce()
    await registry.closeAll()
  })
})

describe('CodexHost routing', () => {
  it('owns every resume interval through attachment, failure, eviction and exit', async () => {
    for (const retired of [false, true]) {
      for (const outcome of ['attach', 'abort', 'evict', 'exit'] as const) {
        const proc = new FakeCodexProcess()
        const host = new CodexHost(proc, { maxBufferedThreads: 1, maxBufferedPerThread: 1 })
        if (retired) host.attach('resume', sink().s)()
        const admission = host.reserveResume('resume')
        expect(host.isAttached('resume')).toBe(true)
        expect(() => host.reserveResume('resume')).toThrow(/already open/)
        expect(() => host.attach('resume', sink().s)).toThrow(/already open/)
        for (let i = 0; i < 12; i++) {
          proc.notify(i === 11 ? 'turn/completed' : 'item/delta', { threadId: 'resume', index: i })
        }
        await flush()
        if (outcome === 'evict') {
          proc.notify('turn/started', { threadId: 'other' })
          await flush()
          expect(() => admission.attach(sink().s)).toThrow(/early history.*evicted/)
        } else if (outcome === 'abort') {
          admission.dispose()
          proc.notify('item/delta', { threadId: 'resume', index: 100 })
          await flush()
          const next = host.reserveResume('resume')
          const result = sink()
          next.attach(result.s)()
          expect(result.seen).toEqual([])
          next.dispose()
        } else {
          if (outcome === 'exit') proc.crash({ code: 7, signal: null })
          const result = sink()
          const detach = admission.attach(result.s)
          expect(result.seen.map((f) => f.params.index)).toEqual([0, 11])
          expect(result.gaps).toEqual([10])
          expect(result.exits).toEqual(outcome === 'exit' ? [{ code: 7, signal: null }] : [])
          admission.dispose() // Consumed reservations cannot detach their successor.
          if (host.alive) expect(host.isAttached('resume')).toBe(true)
          detach()
        }
        admission.dispose()
        expect(host.isAttached('resume')).toBe(false)
        await host.close()
      }
    }
  })

  it('does not resurrect detached threads after the bounded tombstones fill', async () => {
    const proc = new FakeCodexProcess()
    const host = new CodexHost(proc)
    for (let i = 0; i <= 1_000; i++) host.attach(`t${i}`, sink().s)()
    proc.notify('turn/started', { threadId: 't0', turn: { id: 'late' } })
    await flush()
    expect(() => host.attach('t0', sink().s)).toThrow(/early history.*evicted/)
    expect(host.acceptsNewThreads).toBe(false)
    await host.close()
  })

  it('retains completion and exit across random early overflows and reports every discarded frame', async () => {
    let seed = 42
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    for (let sample = 0; sample < 30; sample++) {
      const proc = new FakeCodexProcess()
      const capacity = 1 + Math.floor(random() * 5)
      const host = new CodexHost(proc, { maxBufferedPerThread: capacity })
      const count = capacity + 5 + Math.floor(random() * 25)
      const completionAt = capacity + Math.floor(random() * (count - capacity))
      for (let i = 0; i < count; i++) {
        proc.notify(
          i === completionAt ? 'turn/completed' : 'item/delta',
          {
            threadId: 'early',
            turn: { id: 'done' },
            index: i,
          },
          i,
        )
      }
      await flush()
      const crashed = sample % 2 === 0
      if (crashed) proc.crash({ code: 7, signal: null })
      const result = sink()
      const detach = host.attach('early', result.s)
      expect(result.seen.filter((f) => f.method === 'turn/completed')).toHaveLength(1)
      expect(result.gaps).toEqual([count - capacity - 1])
      expect(result.seen).toHaveLength(capacity + 1)
      expect(result.exits).toEqual(crashed ? [{ code: 7, signal: null }] : [])
      detach()
      proc.notify('item/delta', { threadId: 'early' })
      await flush()
      expect(result.seen).toHaveLength(capacity + 1)
      await host.close()
    }
  })

  it('refuses an evicted early history explicitly rather than attaching an apparently idle thread', async () => {
    const proc = new FakeCodexProcess()
    let first = true
    const registry = new CodexHostRegistry(async () => {
      const next = first ? proc : new FakeCodexProcess()
      first = false
      return new CodexHost(next, { maxBufferedThreads: 2 })
    })
    const host = await registry.acquire('/bounded')
    const active = sink()
    host.attach('active', active.s)
    for (let i = 0; i < 3; i++) proc.notify('turn/completed', { threadId: `t${i}`, turn: { id: 'done' } })
    await flush()
    expect(() => host.attach('t0', sink().s)).toThrow(/early history.*evicted/)
    const retained = sink()
    host.attach('t2', retained.s)
    expect(retained.seen[0]?.method).toBe('turn/completed')
    // More traffic from an evicted ID must not make its history trustworthy.
    proc.notify('item/delta', { threadId: 't0' })
    for (let i = 3; i < 50; i++) proc.notify('turn/completed', { threadId: `t${i}`, turn: { id: 'done' } })
    await flush()
    expect(() => host.attach('t0', sink().s)).toThrow(/early history.*evicted/)
    expect(() => host.attach('t49', sink().s)).toThrow(/early history.*evicted/)
    const next = await registry.acquire('/bounded')
    expect(next).not.toBe(host)
    expect(host.replacedBecause).toBe('buffer-overflow')
    expect(host.alive).toBe(true)
    proc.notify('turn/completed', { threadId: 'active', turn: { id: 'still-running' } })
    await flush()
    expect(active.seen).toHaveLength(1)
    await registry.closeAll()
  })

  it('routes the interleaved recorded trace to one sink per thread', async () => {
    const proc = new FakeCodexProcess()
    const host = new CodexHost(proc)
    const threads = threadByPrompt(loadTrace(GATE_TRACE))
    const sinks = Object.fromEntries(Object.entries(threads).map(([k, id]) => [k, { id, ...sink() }]))
    for (const { id, s } of Object.values(sinks)) host.attach(id, s)
    const account = vi.fn()
    host.onHostNotification(account)
    const frames = loadTrace(GATE_TRACE)
      .filter((f) => f.direction === 'in' && f.message.method && f.message.id === undefined)
      .map((f) => f.message)
    proc.send(...frames)
    await flush()
    for (const { id, seen } of Object.values(sinks)) {
      expect(seen.length).toBeGreaterThan(5)
      expect(seen.every((f) => (f.params.threadId ?? f.params.thread?.id) === id)).toBe(true)
      expect(seen.filter((f) => f.method === 'turn/completed')).toHaveLength(1)
    }
    const threadless = frames.filter((f) => f.params?.threadId === undefined && f.method !== 'thread/started')
    expect(account).toHaveBeenCalledTimes(threadless.length)
    expect(account.mock.calls.map((c) => c[0])).toContain('account/rateLimits/updated')
  })

  it('buffers frames that arrive before attach and replays them in order', async () => {
    const proc = new FakeCodexProcess()
    const host = new CodexHost(proc)
    // Response and first notifications in one chunk, as codex writes them.
    proc.notify('thread/started', { thread: { id: 't1' } }, 1)
    proc.notify('turn/started', { threadId: 't1', turn: { id: 'u' } }, 2)
    await flush()
    const { s, seen } = sink()
    host.attach('t1', s)
    expect(seen.map((f) => [f.method, f.at])).toEqual([
      ['thread/started', 1],
      ['turn/started', 2],
    ])
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u' } })
    await flush()
    expect(seen).toHaveLength(3)
  })

  it('drops frames of detached threads and bounds the early buffer', async () => {
    const proc = new FakeCodexProcess()
    const host = new CodexHost(proc, { maxBufferedPerThread: 2, maxBufferedThreads: 1, idleCloseMs: 60_000 })
    const a = sink()
    host.attach('a', a.s)()
    proc.notify('turn/started', { threadId: 'a', turn: { id: 'u' } })
    for (let i = 0; i < 5; i++) proc.notify('warning', { threadId: 'x', message: String(i) })
    proc.notify('warning', { threadId: 'y', message: 'evicts x' })
    await flush()
    expect(a.seen).toEqual([])
    const x = sink()
    expect(() => host.attach('x', x.s)).toThrow(/early history.*evicted/)
    expect(x.seen).toEqual([]) // evicted by y (one buffered thread max)
    const y = sink()
    host.attach('y', y.s)
    expect(y.seen.map((f) => f.params.message)).toEqual(['evicts x'])
    const late = sink()
    host.attach('a', late.s) // re-attaching a retired thread (resume) works again
    proc.notify('turn/started', { threadId: 'a', turn: { id: 'v' } })
    await flush()
    expect(late.seen).toHaveLength(1)
  })

  it('answers codex requests with the decline policy', async () => {
    const proc = new FakeCodexProcess()
    new CodexHost(proc)
    proc.send(
      { id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 't' } },
      { id: 2, method: 'applyPatchApproval', params: {} },
      { id: 3, method: 'mcpServer/elicitation/request', params: {} },
      { id: 4, method: 'item/tool/call', params: {} },
      { id: 5, method: 'account/chatgptAuthTokens/refresh', params: {} },
    )
    await flush()
    await flush()
    const byId = Object.fromEntries(proc.replies().map((r) => [r.id, r]))
    expect(byId[1]).toEqual({ id: 1, result: { decision: 'decline' } })
    expect((byId[2] as any).result.decision.denied.rejection).toMatch(/Bridge/)
    expect(byId[3]).toEqual({ id: 3, result: { action: 'decline', content: null, _meta: null } })
    expect((byId[4] as any).result).toMatchObject({ success: false })
    expect(byId[5]).toMatchObject({ error: { code: METHOD_NOT_FOUND } })
  })

  it('notifies every sink when the process exits and refuses new threads', () => {
    const proc = new FakeCodexProcess()
    const host = new CodexHost(proc)
    const a = sink()
    const b = sink()
    host.attach('a', a.s)
    host.attach('b', b.s)
    const closed = vi.fn()
    host.onClose(closed)
    proc.crash({ code: 3, signal: null })
    expect(a.exits).toEqual([{ code: 3, signal: null }])
    expect(b.exits).toEqual([{ code: 3, signal: null }])
    expect(closed).toHaveBeenCalledOnce()
    expect(host.alive).toBe(false)
    expect(() => host.attach('c', sink().s)).toThrow('closed')
  })

  it('closes the process after the last thread detached and the idle grace passed', () => {
    vi.useFakeTimers()
    const proc = new FakeCodexProcess()
    const host = new CodexHost(proc, { idleCloseMs: 1_000 })
    const detach = host.attach('a', sink().s)
    detach()
    vi.advanceTimersByTime(500)
    host.attach('b', sink().s)() // a new session cancels the pending close…
    vi.advanceTimersByTime(999)
    expect(proc.closeCalls).toBe(0)
    vi.advanceTimersByTime(1) // …and the grace restarts from its detach
    expect(proc.closeCalls).toBe(1)
  })
})

describe('answerServerRequest', () => {
  it('rejects anything it does not know', () => {
    expect(() => answerServerRequest('currentTime/read')).toThrow(JsonRpcError)
  })
})

describe('CodexHostRegistry', () => {
  it('starts one host per home under concurrent acquire and restarts a dead one', async () => {
    const procs: FakeCodexProcess[] = []
    const start = vi.fn(async () => {
      const p = new FakeCodexProcess()
      procs.push(p)
      return new CodexHost(p)
    })
    const registry = new CodexHostRegistry(start)
    const [a, b] = await Promise.all([registry.acquire('/home'), registry.acquire('/home')])
    expect(a).toBe(b)
    expect(start).toHaveBeenCalledTimes(1)
    procs[0]!.crash()
    const c = await registry.acquire('/home')
    expect(c).not.toBe(a)
    expect(start).toHaveBeenCalledTimes(2)
    await registry.closeAll()
    expect(procs[1]!.closeCalls).toBe(1)
  })

  it('forgets a failed start so the next acquire retries', async () => {
    let fail = true
    const registry = new CodexHostRegistry(async () => {
      if (fail) throw new Error('no codex')
      return new CodexHost(new FakeCodexProcess())
    })
    await expect(registry.acquire('/h')).rejects.toThrow('no codex')
    fail = false
    await expect(registry.acquire('/h')).resolves.toBeInstanceOf(CodexHost)
  })
})
