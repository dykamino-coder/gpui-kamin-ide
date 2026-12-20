import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { followActivity } from './follow-activity'
import { CodexHost } from './codex-host'
import { CodexAgentSession } from './codex-session'
import { FakeCodexProcess, flush } from './fixtures/fake-process'

// ChatGPT subagents (codex multi-agent) are threads the session's thread
// spawns. Their frames name the child thread, which no Bridge session had
// attached: they waited in the host's early buffer until evicted, Stop did not
// reach them and nothing ended them with the session. Shapes follow codex
// app-server-protocol v2 (Thread.parentThreadId, collabAgentToolCall).

const thread = (id: string) => ({ thread: { id, model: 'gpt-5.5', cwd: '/w', path: null }, model: 'gpt-5.5' })

async function started() {
  let turns = 0
  const proc = new FakeCodexProcess({
    'thread/start': () => thread('t1'),
    'turn/start': () => ({ turn: { id: `u${++turns}`, status: 'inProgress', error: null } }),
    'turn/interrupt': () => ({}),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
  })
  const host = new CodexHost(proc)
  const session = await CodexAgentSession.start({ host, cwd: '/w', model: 'gpt-5.5' })
  const seen: Array<{ agent: string; event: AgentEvent }> = []
  session.subagents.subscribe((agent, event) => seen.push({ agent, event }))
  const childStarted = (id: string, parent = 't1') =>
    proc.notify('thread/started', { thread: { id, parentThreadId: parent, model: 'gpt-5.5' } })
  const said = (threadId: string, text: string) =>
    proc.notify('item/completed', { threadId, turnId: 'cu', item: { type: 'agentMessage', id: `m-${text}`, text } })
  const texts = (agent: string) =>
    seen.filter((s) => s.agent === agent && s.event.kind === 'message.assistant').map((s) => (s.event as any).text)
  return { proc, host, session, seen, childStarted, said, texts }
}

describe('ChatGPT subagents belong to the session that spawned them', () => {
  it("a subagent's frames reach its session, including those that came before its claim", async () => {
    const { proc, host, childStarted, said, texts } = await started()
    childStarted('c1')
    said('c1', 'reading the README')
    await flush()
    expect(host.isAttached('c1')).toBe(true)
    expect(texts('c1')).toEqual(['reading the README'])
    // A child whose start did not name its parent is claimed by the spawn call.
    proc.notify('thread/started', { thread: { id: 'c2', model: 'gpt-5.5' } })
    said('c2', 'early')
    proc.notify('item/completed', {
      threadId: 't1',
      turnId: 'u1',
      item: {
        type: 'collabAgentToolCall',
        id: 's',
        tool: 'spawnAgent',
        status: 'completed',
        receiverThreadIds: ['c2'],
      },
    })
    await flush()
    expect(texts('c2')).toEqual(['early'])
    // Its own subagent belongs to the same session.
    childStarted('g1', 'c2')
    said('g1', 'grandchild')
    await flush()
    expect(texts('g1')).toEqual(['grandchild'])
    await host.close()
  })

  // codex 0.177.3 (subagents.codex.test.ts trace): no thread/started for a
  // subagent; the spawn item names the child and its model, in the stream of
  // whichever thread spawned it.
  it('follows children named only by spawn items, at any depth, with the model each runs', async () => {
    const { proc, host, session, seen, said, texts } = await started()
    const spawn = (threadId: string, item: Record<string, unknown>) =>
      proc.notify('item/completed', { threadId, turnId: 'u1', item: { id: 's-' + threadId, ...item } })
    spawn('t1', {
      type: 'collabAgentToolCall',
      tool: 'spawnAgent',
      status: 'completed',
      receiverThreadIds: ['c1'],
      model: 'gpt-5.6-luna',
    })
    spawn('c1', { type: 'subAgentActivity', kind: 'started', agentThreadId: 'g1', model: 'gpt-6.3-astra' })
    said('g1', 'grandchild')
    await flush()
    expect(session.subagents.ids).toEqual(['c1', 'g1'])
    expect(session.subagents.parentOf('g1')).toBe('c1')
    expect(texts('g1')).toEqual(['grandchild'])
    for (const [agent, model] of [
      ['c1', 'gpt-5.6-luna'],
      ['g1', 'gpt-6.3-astra'],
    ])
      expect(seen.find((s) => s.agent === agent)?.event).toMatchObject({ kind: 'session.started', model })
    await host.close()
  })

  it('reports owned active to idle transitions once and keeps status frames out of transcripts', async () => {
    const { proc, host, session, seen, childStarted } = await started()
    const idle: unknown[] = []
    const off = followActivity(
      session,
      () => {},
      () => {},
      (info) => idle.push(info),
    )
    const status = (threadId: string, type: string) =>
      proc.notify('thread/status/changed', { threadId, status: { type, activeFlags: [] } })
    proc.notify('thread/started', {
      thread: { id: 'c1', parentThreadId: 't1', agentRole: 'reader', agentNickname: 'Ada' },
    })
    for (const id of ['t1', 'foreign']) {
      status(id, 'active')
      status(id, 'idle')
    }
    for (const state of ['idle', 'active', 'systemError', 'idle', 'active', 'notLoaded', 'idle']) status('c1', state)
    await flush()
    expect(idle).toEqual([])
    for (const state of ['active', 'active', 'idle', 'idle']) status('c1', state)
    await flush()
    expect(idle).toEqual([{ agentId: 'c1', teammateName: 'Ada', agentType: 'reader', teamName: 't1' }])
    childStarted('c2', 'c1')
    for (const id of ['c1', 'c2']) {
      status(id, 'active')
      status(id, 'idle')
    }
    await flush()
    expect(idle).toHaveLength(3)
    expect(idle[2]).toEqual({ agentId: 'c2', teammateName: 'c2', agentType: 'default', teamName: 'c1' })
    // Only the model c2's start names reaches its journal; no status frame does.
    expect(seen.map((s) => [s.agent, s.event.kind, (s.event as { model?: string }).model])).toEqual([
      ['c2', 'session.started', 'gpt-5.5'],
    ])
    off()
    status('c1', 'active')
    status('c1', 'idle')
    await flush()
    expect(idle).toHaveLength(3)
    await host.close()
  })

  it('releases a child already closed when its spawn receipt arrives', async () => {
    const { proc, host, session, said, texts } = await started()
    said('early', 'before receipt')
    proc.notify('thread/closed', { threadId: 'early' })
    said('early', 'after close')
    proc.notify('item/completed', {
      threadId: 't1',
      turnId: 'u1',
      item: { type: 'subAgentActivity', id: 's', kind: 'started', agentThreadId: 'early' },
    })
    await flush()
    expect(session.subagents.ids).toEqual([])
    expect(host.isAttached('early')).toBe(false)
    expect(texts('early')).toEqual(['before receipt'])
    await host.close()
  })

  it('ignores late receipts for retired children and children of a different parent', async () => {
    const { proc, host, session, childStarted, said, texts } = await started()
    childStarted('gone')
    proc.notify('thread/closed', { threadId: 'gone' })
    childStarted('other', 't2')
    said('other', 'different conversation')
    for (const agentThreadId of ['gone', 'other']) {
      proc.notify('item/completed', {
        threadId: 't1',
        turnId: 'u1',
        item: { type: 'subAgentActivity', id: agentThreadId, kind: 'started', agentThreadId },
      })
    }
    await flush()
    expect(session.subagents.ids).toEqual([])
    expect(texts('other')).toEqual([])
    await host.close()
  })

  it.each(['wait', 'sendInput', 'closeAgent'])('does not claim a thread mentioned by %s', async (tool) => {
    const { proc, host, session, said, texts } = await started()
    said('other', 'different conversation')
    proc.notify('item/completed', {
      threadId: 't1',
      turnId: 'u1',
      item: { type: 'collabAgentToolCall', id: 's', tool, status: 'completed', receiverThreadIds: ['other'] },
    })
    await flush()
    expect(session.subagents.ids).toEqual([])
    expect(texts('other')).toEqual([])
    await host.close()
  })

  it('a subagent is heard with the role it was spawned with', async () => {
    const { proc, host, session, said } = await started()
    const roles: Array<[string, string | null | undefined]> = []
    session.subagents.subscribe((agent, _event, role) => roles.push([agent, role]))
    proc.notify('thread/started', { thread: { id: 'c1', parentThreadId: 't1', agentRole: 'reviewer' } })
    said('c1', 'reviewing')
    await flush()
    expect(roles).toContainEqual(['c1', 'reviewer'])
    await host.close()
  })

  it("Stop of the session's turn interrupts its running subagents", async () => {
    const { proc, host, session, childStarted } = await started()
    await session.send('delegate') // the parent turn runs
    childStarted('c1')
    proc.notify('turn/started', { threadId: 'c1', turn: { id: 'cu', status: 'inProgress' } })
    await flush()
    await session.interrupt()
    expect(proc.requests('turn/interrupt')).toEqual(expect.arrayContaining([{ threadId: 'c1', turnId: 'cu' }]))
    await host.close()
  })

  it('a session that ends lets its subagents go; a closed subagent is released', async () => {
    const { proc, host, session, seen, childStarted, said, texts } = await started()
    childStarted('c1')
    childStarted('c2')
    proc.notify('thread/closed', { threadId: 'c2' })
    await flush()
    expect(host.isAttached('c2')).toBe(false)
    proc.notify('turn/started', { threadId: 'c1', turn: { id: 'cu', status: 'inProgress' } })
    await flush()
    await session.stop()
    expect(proc.requests('turn/interrupt')).toEqual(expect.arrayContaining([{ threadId: 'c1', turnId: 'cu' }]))
    expect(proc.requests('thread/unsubscribe')).toEqual(expect.arrayContaining([{ threadId: 'c1' }]))
    expect(host.isAttached('c1')).toBe(false)
    expect(
      seen
        .filter((s) => s.event.kind === 'session.exited')
        .map((s) => s.agent)
        .sort(),
    ).toEqual(['c1', 'c2'])
    said('c1', 'after the end')
    childStarted('c3')
    await flush()
    expect(texts('c1')).toEqual([])
    expect(host.isAttached('c3')).toBe(false)
    await host.close()
  })
})
