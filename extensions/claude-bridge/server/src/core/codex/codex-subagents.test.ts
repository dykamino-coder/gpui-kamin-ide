import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../shared/agent-events'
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
