import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexHost } from './codex-host'
import { COMPLETED_TURNS_KEPT } from './active-turn'
import { CodexAgentSession } from './codex-session'
import { bridgeMcpThreadConfig } from './config-toml'
import { FakeCodexProcess, flush } from './fixtures/fake-process'

const thread = (id: string) => ({ thread: { id, model: 'gpt-5.5', cwd: '/w', path: null }, model: 'gpt-5.5' })

function setup(extra: Record<string, (p: any) => unknown> = {}) {
  let turns = 0
  const proc = new FakeCodexProcess({
    'thread/start': () => thread('t1'),
    'thread/resume': (p) => thread(p.threadId),
    'turn/start': () => ({ turn: { id: `u${++turns}`, status: 'inProgress', error: null } }),
    'turn/steer': (p) => ({ turnId: p.expectedTurnId }),
    'turn/interrupt': () => ({}),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
    ...extra,
  })
  const host = new CodexHost(proc)
  return { proc, host }
}

async function started(
  extra?: Record<string, (p: any) => unknown>,
  options: Partial<Parameters<typeof CodexAgentSession.start>[0]> = {},
) {
  const { proc, host } = setup(extra)
  const session = await CodexAgentSession.start({ host, cwd: '/w', model: 'gpt-5.5', ...options })
  const events: AgentEvent[] = []
  session.events.subscribe((e) => events.push(e))
  return { proc, host, session, events }
}

describe('CodexAgentSession', () => {
  it.each(['paginated', 'legacy', undefined, 'future'])(
    'uses the actual resumed thread history mode %s',
    async (historyMode) => {
      const { session, host } = await started(
        {
          'thread/resume': () => ({ ...thread('old'), thread: { ...thread('old').thread, historyMode } }),
        },
        { resumeThreadId: 'old' },
      )
      expect(session.navigationAvailable).toBe(historyMode === 'paginated')
      await host.close()
    },
  )
  it('a new thread has no history until its first turn, and codex is not asked for one', async () => {
    const { session, host, proc } = await started({
      'thread/turns/list': () => ({ data: [{ id: 'u1', status: 'completed' }] }),
    })
    // codex refuses thread/turns/list on a thread with no user message yet.
    expect(session.hasTurns).toBe(false)
    expect(await session.history()).toEqual({ data: [], nextCursor: null })
    expect(proc.requests('thread/turns/list')).toEqual([])
    await session.send('hello')
    expect(session.hasTurns).toBe(true)
    expect(await session.history()).toMatchObject({ data: [{ id: 'u1' }] })
    await host.close()
  })
  it('reads bounded summary pages and only the first item of a chosen turn', async () => {
    const { session, host, proc } = await started(
      {
        'thread/turns/list': () => ({ data: [{ id: 'old', status: 'completed' }], nextCursor: 'older' }),
        'thread/items/list': () => ({ data: [{ item: { type: 'userMessage', id: 'first', clientId: 'submission' } }] }),
        'thread/revert': () => thread('t1'),
      },
      // A resumed thread has the turns it was saved with.
      { resumeThreadId: 't1' },
    )
    expect(session.hasTurns).toBe(true)
    expect(await session.history('cursor')).toMatchObject({ nextCursor: 'older' })
    expect(await session.historyTurn('old')).toMatchObject({ items: [{ id: 'first' }] })
    await session.revert('old')
    expect(proc.requests('thread/turns/list')[0]).toEqual({
      threadId: 't1',
      limit: 20,
      sortDirection: 'desc',
      itemsView: 'summary',
      cursor: 'cursor',
    })
    expect(proc.requests('thread/items/list')[0]).toEqual({
      threadId: 't1',
      turnId: 'old',
      sortDirection: 'asc',
      limit: 1,
    })
    expect(proc.requests('thread/read')).toEqual([])
    await host.close()
  })
  it('delivers notifications during repeated warm resumes and releases failed admissions', async () => {
    for (const running of [false, true]) {
      let fail = true
      const { proc, host } = setup({
        'thread/resume': () => {
          if (fail) throw new Error('resume unavailable')
          proc.notify('turn/started', { threadId: 't1', turn: { id: 'resumed' } })
          if (!running)
            proc.notify('turn/completed', {
              threadId: 't1',
              turn: { id: 'resumed', status: 'completed' },
            })
          return thread('t1')
        },
      })
      host.attach('t1', { onNotification() {}, onGap() {}, onExit() {} })()
      await expect(CodexAgentSession.start({ host, cwd: '/w', resumeThreadId: 't1' })).rejects.toThrow(
        'resume unavailable',
      )
      expect(host.isAttached('t1')).toBe(false)
      fail = false
      const session = await CodexAgentSession.start({ host, cwd: '/w', resumeThreadId: 't1' })
      expect(session.running).toBe(running)
      const events: AgentEvent[] = []
      session.events.subscribe((e) => events.push(e))
      expect(events.some((e) => e.kind === 'turn.started')).toBe(true)
      expect(events.some((e) => e.kind === 'turn.completed')).toBe(!running)
      await host.close()
    }
  })

  it('preserves the latest running state across arbitrary pre-attachment turn boundaries', async () => {
    let seed = 123
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    for (let sample = 0; sample < 30; sample++) {
      const proc = new FakeCodexProcess({ 'thread/start': () => thread('t1') })
      const host = new CodexHost(proc, { maxBufferedPerThread: 1 + Math.floor(random() * 5) })
      const count = 5 + Math.floor(random() * 12)
      const running = sample % 2 === 0
      for (let i = 0; i < count; i++) {
        proc.notify('turn/started', { threadId: 't1', turn: { id: `u${i}` } })
        for (let j = 0; j < Math.floor(random() * 5); j++)
          proc.notify('item/agentMessage/delta', { threadId: 't1', delta: 'text' })
        if (i < count - 1 || !running)
          proc.notify('turn/completed', { threadId: 't1', turn: { id: `u${i}`, status: 'completed' } })
      }
      await flush()
      const session = await CodexAgentSession.start({ host, cwd: '/w' })
      expect(session.running).toBe(running)
      const events: AgentEvent[] = []
      session.events.subscribe((event) => events.push(event))
      expect(events.some((event) => event.kind === 'stream.gap')).toBe(true)
      if (running) {
        proc.notify('turn/completed', { threadId: 't1', turn: { id: `u${count - 1}`, status: 'completed' } })
        await flush()
        expect(session.running).toBe(false)
      }
      await host.close()
    }
  })

  it('retains the actual failed turn and exit after a pre-subscription event gap', async () => {
    const { host } = setup()
    const session = await CodexAgentSession.start({ host, cwd: '/w' })
    for (let i = 0; i < 10_001; i++) {
      session.onNotification('turn/started', { threadId: 't1', turn: { id: 'u1' } }, i)
    }
    session.onNotification(
      'turn/completed',
      {
        threadId: 't1',
        turn: { id: 'u1', status: 'failed', error: { message: 'failed turn' } },
      },
      20_000,
    )
    session.onExit({ code: 7, signal: null })
    const events: AgentEvent[] = []
    session.events.subscribe((event) => events.push(event))
    expect(events.slice(-3)).toEqual([
      expect.objectContaining({ kind: 'stream.gap', droppedEvents: 2 }),
      expect.objectContaining({ kind: 'turn.completed', status: 'failed', error: { message: 'failed turn' } }),
      expect.objectContaining({ kind: 'session.exited', code: 7 }),
    ])
  })

  it('starts a locked-down thread carrying the session MCP endpoint', async () => {
    const config = bridgeMcpThreadConfig({ url: 'http://127.0.0.1:1/mcp/s', token: 'tok' })
    const { proc, session } = await started(undefined, { threadConfig: config, developerInstructions: 'be Bridge' })
    expect(proc.requests('thread/start')).toEqual([
      {
        model: 'gpt-5.5',
        cwd: '/w',
        approvalPolicy: 'never',
        sandbox: 'read-only',
        historyMode: 'paginated',
        config,
        developerInstructions: 'be Bridge',
      },
    ])
    expect(session.conversationId()).toBe('t1')
    expect(session.capabilities).toEqual({ nativeSteer: true, liveModelSwitch: true, normalizedTranscript: true })
  })

  it('resumes by thread id and re-sends the thread config', async () => {
    const config = bridgeMcpThreadConfig({ url: 'http://127.0.0.1:1/mcp/s2', token: 'tok2' })
    const { proc, session } = await started(undefined, { resumeThreadId: 'old', threadConfig: config })
    expect(proc.requests('thread/resume')).toEqual([
      expect.objectContaining({ threadId: 'old', config, excludeTurns: true, approvalPolicy: 'never' }),
    ])
    expect(session.conversationId()).toBe('old')
  })

  it('compacts with thread/compact/start, after a running turn ends, never as a text turn', async () => {
    const { proc, session, events } = await started({ 'thread/compact/start': () => ({}) })
    await session.send('work')
    expect(proc.requests('turn/start')).toHaveLength(1)
    proc.notify('turn/started', { threadId: 't1', turn: { id: 'u1' } })
    await flush()
    let finished = false
    const compacting = session.compact().then(() => {
      finished = true
    })
    await flush()
    const receipt = (turnId: string) => ({ threadId: 't1', turnId, item: { type: 'contextCompaction', id: turnId } })
    proc.notify('item/completed', receipt('u1'))
    expect(proc.requests('thread/compact/start')).toEqual([])
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null, items: [] } })
    await flush()
    expect(finished).toBe(false)
    proc.notify('turn/started', { threadId: 't1', turn: { id: 'compact-1' } })
    proc.notify('item/completed', receipt('compact-1'))
    await flush()
    expect(finished).toBe(false)
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'compact-1', status: 'completed', error: null } })
    await compacting
    const receipts = events.filter((e) => e.kind === 'context.compaction')
    expect(receipts.map((e) => e.trigger ?? 'auto')).toEqual(['auto', 'manual'])
    expect(proc.requests('thread/compact/start')).toEqual([{ threadId: 't1' }])
    expect(proc.requests('turn/start')).toHaveLength(1)
    expect(proc.requests('turn/steer')).toEqual([])
  })

  it.each(['failed', 'interrupted', 'exit', 'missing-receipt'])(
    'rejects compaction without a successful native receipt: %s',
    async (failure) => {
      const { proc, session } = await started({ 'thread/compact/start': () => ({}) })
      const compacting = session.compact()
      const rejected = expect(compacting).rejects.toThrow(/compact|exited/i)
      await flush()
      proc.notify('turn/started', { threadId: 't1', turn: { id: 'c1' } })
      if (failure !== 'missing-receipt')
        proc.notify('item/completed', { threadId: 't1', turnId: 'c1', item: { type: 'contextCompaction', id: 'ci' } })
      if (failure === 'exit') session.onExit({ code: 1, signal: null })
      else
        proc.notify('turn/completed', {
          threadId: 't1',
          turn: { id: 'c1', status: failure === 'missing-receipt' ? 'completed' : failure, error: null },
        })
      await rejected
    },
  )

  it('accepts a compaction receipt that precedes the RPC acknowledgement', async () => {
    const { proc, session } = await started({
      'thread/compact/start': () => {
        proc.notify('turn/started', { threadId: 't1', turn: { id: 'c1' } })
        proc.notify('item/completed', { threadId: 't1', turnId: 'c1', item: { type: 'contextCompaction', id: 'ci' } })
        proc.notify('turn/completed', { threadId: 't1', turn: { id: 'c1', status: 'completed' } })
        return {}
      },
    })
    await session.compact()
  })

  it('remembers a window of completed turns, not every turn of a long session', async () => {
    const { proc, session } = await started()
    const total = COMPLETED_TURNS_KEPT * 20
    for (let i = 0; i < total; i++) {
      proc.notify('turn/started', { threadId: 't1', turn: { id: `u${i}` } })
      proc.notify('turn/completed', { threadId: 't1', turn: { id: `u${i}`, status: 'completed' } })
    }
    await flush()
    expect((session as unknown as { turn: { completed: Set<string> } }).turn.completed.size).toBe(COMPLETED_TURNS_KEPT)

    // What can still arrive late names a recent turn: it does not start again.
    for (const late of [total - 1, total - COMPLETED_TURNS_KEPT]) {
      proc.notify('turn/started', { threadId: 't1', turn: { id: `u${late}` } })
      await flush()
      expect(session.running).toBe(false)
    }
    // A turn completed twice keeps its place among the recent ones.
    proc.notify('turn/completed', {
      threadId: 't1',
      turn: { id: `u${total - COMPLETED_TURNS_KEPT}`, status: 'completed' },
    })
    proc.notify('turn/started', { threadId: 't1', turn: { id: 'next' } })
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'next', status: 'completed' } })
    proc.notify('turn/started', { threadId: 't1', turn: { id: `u${total - COMPLETED_TURNS_KEPT}` } })
    await flush()
    expect(session.running).toBe(false)
  })

  it('does not accept delayed receipts from an earlier compaction on repeated returns', async () => {
    const { proc, session } = await started({ 'thread/compact/start': () => ({}) })
    const complete = (id: string) => {
      proc.notify('turn/started', { threadId: 't1', turn: { id } })
      proc.notify('item/completed', { threadId: 't1', turnId: id, item: { type: 'contextCompaction', id } })
      proc.notify('turn/completed', { threadId: 't1', turn: { id, status: 'completed' } })
    }
    const first = session.compact()
    await flush()
    complete('first')
    await first
    let finished = false
    const second = session.compact().then(() => {
      finished = true
    })
    await flush()
    complete('first')
    proc.notify('item/completed', { threadId: 't1', item: { type: 'contextCompaction', id: 'malformed' } })
    proc.notify('turn/completed', { threadId: 't1', turn: { status: 'completed' } })
    await flush()
    expect(finished).toBe(false)
    complete('second')
    await second
    expect(proc.requests('thread/compact/start')).toHaveLength(2)
  })

  it('releases a failed compact request so a retry can get its own receipt', async () => {
    let fail = true
    const { proc, session } = await started({
      'thread/compact/start': () => {
        if (fail) throw new Error('compact rejected')
        return {}
      },
    })
    await expect(session.compact()).rejects.toThrow('compact rejected')
    fail = false
    const retried = session.compact()
    await flush()
    proc.notify('turn/started', { threadId: 't1', turn: { id: 'retry' } })
    proc.notify('item/completed', { threadId: 't1', turnId: 'retry', item: { type: 'contextCompaction', id: 'ci' } })
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'retry', status: 'completed' } })
    await retried
  })

  it.each(['stop', 'gap', 'timeout'])('rejects an unconfirmed compaction on %s', async (failure) => {
    vi.useFakeTimers()
    try {
      const { session } = await started({ 'thread/compact/start': () => ({}) })
      const compacting = session.compact()
      const rejected = expect(compacting).rejects.toThrow(/compact/i)
      await vi.advanceTimersByTimeAsync(0)
      if (failure === 'stop') await session.stop()
      else if (failure === 'gap') session.onGap(1)
      else await vi.advanceTimersByTimeAsync(120_000)
      await rejected
    } finally {
      vi.useRealTimers()
    }
  })

  it('emits session.started, then the thread notifications it owns', async () => {
    const { proc, events } = await started()
    proc.notify('turn/started', { threadId: 'other', turn: { id: 'x' } })
    proc.notify('turn/started', { threadId: 't1', turn: { id: 'u1' } }, 7)
    await flush()
    expect(events).toEqual([
      expect.objectContaining({ kind: 'session.started', engine: 'codex', model: 'gpt-5.5', resumed: false }),
      { kind: 'turn.started', threadId: 't1', turnId: 'u1', at: 7 },
    ])
  })

  it('sends a turn with submission id, pending model and effort; steers while it runs', async () => {
    const { proc, session, events } = await started(undefined, { effort: 'high' })
    expect(await session.setModel('gpt-6-sol')).toBe('next-turn')
    await session.send('hello', 'sub-1')
    expect(proc.requests('turn/start')).toEqual([
      {
        threadId: 't1',
        input: [{ type: 'text', text: 'hello', text_elements: [] }],
        clientUserMessageId: 'sub-1',
        model: 'gpt-6-sol',
        effort: 'high',
        summary: 'auto',
      },
    ])
    expect(session.running).toBe(true)
    session.setEffort('xhigh')
    await session.send('more', 'sub-2')
    expect(events.filter((e) => e.kind === 'turn.requestAccepted')).toEqual([
      expect.objectContaining({ turnId: 'u1', requestedEffort: 'high', clientUserMessageId: 'sub-1' }),
      expect.objectContaining({ turnId: 'u1', clientUserMessageId: 'sub-2' }),
    ])
    expect(proc.requests('turn/steer')).toEqual([
      {
        threadId: 't1',
        input: [{ type: 'text', text: 'more', text_elements: [] }],
        expectedTurnId: 'u1',
        clientUserMessageId: 'sub-2',
      },
    ])
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null } })
    await flush()
    expect(session.running).toBe(false)
    await session.send('next')
    expect(proc.requests('turn/start')[1]).not.toHaveProperty('model') // the switch applied once
  })

  it('sends a model picked while a turn request was under way with the next turn', async () => {
    let ctx!: Awaited<ReturnType<typeof started>>
    let turns = 0
    ctx = await started({
      'turn/start': () => {
        if (++turns === 1) void ctx.session.setModel('gpt-6-sol')
        return { turn: { id: `m${turns}`, status: 'completed', error: null } }
      },
    })
    await ctx.session.send('first')
    await ctx.session.send('second')
    const starts = ctx.proc.requests('turn/start')
    expect(starts[0]).not.toHaveProperty('model')
    expect(starts[1]).toHaveProperty('model', 'gpt-6-sol')
  })

  it('distinguishes an omitted effort from a rejected turn request', async () => {
    const { session, events } = await started()
    await session.send('first')
    expect(events).toContainEqual(expect.objectContaining({ kind: 'turn.requestAccepted', requestedEffort: null }))
    const rejected = await started({
      'turn/start': () => {
        throw new Error('rejected')
      },
    })
    await expect(rejected.session.send('first')).rejects.toThrow('rejected')
    expect(rejected.events.some((e) => e.kind === 'turn.requestAccepted')).toBe(false)
  })

  it('starts a new turn when a steer loses the race with turn completion', async () => {
    let proc!: FakeCodexProcess
    const ctx = await started({
      'turn/steer': () => {
        proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null } })
        throw new Error('no active turn')
      },
    })
    proc = ctx.proc
    await ctx.session.send('first')
    await ctx.session.steer('late')
    expect(proc.requests('turn/start').map((p) => p.input[0].text)).toEqual(['first', 'late'])
  })

  it('never starts a turn after shutdown while preparing context', async () => {
    const { proc, session } = await started()
    const entered = Promise.withResolvers<void>()
    const rules = Promise.withResolvers<null>()
    const send = session.send('late', undefined, () => {
      entered.resolve()
      return rules.promise
    })
    await entered.promise
    await session.stop()
    rules.resolve(null)
    await expect(send).rejects.toThrow('not running')
    expect(proc.requests('turn/start')).toHaveLength(0)
  })

  it('does not adopt a turn that already completed before turn/start answered', async () => {
    let proc!: FakeCodexProcess
    const ctx = await started({
      'turn/start': () => {
        proc.notify('turn/started', { threadId: 't1', turn: { id: 'u9' } })
        proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u9', status: 'completed', error: null } })
        return { turn: { id: 'u9', status: 'inProgress', error: null } }
      },
    })
    proc = ctx.proc
    await ctx.session.send('fast')
    await flush()
    expect(ctx.session.running).toBe(false)
    await expect(ctx.session.waitForIdle(10)).resolves.toBeUndefined()
  })

  it('interrupts only a running turn, and says so when there is none to end', async () => {
    const { proc, session } = await started()
    expect(await session.interrupt()).toBe('ChatGPT has not started the turn yet')
    expect(proc.requests('turn/interrupt')).toEqual([])
    await session.send('go')
    expect(await session.interrupt()).toBeUndefined()
    expect(proc.requests('turn/interrupt')).toEqual([{ threadId: 't1', turnId: 'u1' }])
  })

  it('waitForIdle resolves on completion and times out otherwise', async () => {
    const { proc, session } = await started()
    await session.send('go')
    await expect(session.waitForIdle(10)).rejects.toThrow('still running')
    const idle = session.waitForIdle(1_000)
    proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null } })
    await expect(idle).resolves.toBeUndefined()
  })

  it('stop interrupts, unsubscribes, detaches and ends the stream once', async () => {
    const { proc, host, session, events } = await started()
    await session.send('go')
    await session.stop('tab_closed')
    await session.stop()
    expect(proc.requests('turn/interrupt')).toEqual([{ threadId: 't1', turnId: 'u1' }])
    expect(proc.requests('thread/unsubscribe')).toEqual([{ threadId: 't1' }])
    expect(host.threadCount).toBe(0)
    expect(events.filter((e) => e.kind === 'session.exited')).toEqual([
      expect.objectContaining({ reason: 'tab_closed', code: null }),
    ])
    expect(session.events.closed).toBe(true)
    await expect(session.send('after')).rejects.toThrow('not running')
  })

  it('reports an app-server exit to the session', async () => {
    const { proc, session, events } = await started()
    await session.send('go')
    const idle = session.waitForIdle(1_000)
    proc.crash({ code: 101, signal: null })
    await expect(idle).resolves.toBeUndefined()
    expect(events.at(-1)).toMatchObject({ kind: 'session.exited', code: 101, reason: 'codex app-server exited' })
    await expect(session.send('x')).rejects.toThrow('not running')
  })

  it('propagates a failed thread start', async () => {
    const { host } = setup({
      'thread/start': () => {
        throw new Error('mcp bridge required but failed')
      },
    })
    await expect(CodexAgentSession.start({ host, cwd: '/w' })).rejects.toThrow('mcp bridge required')
    expect(host.threadCount).toBe(0)
  })
})
