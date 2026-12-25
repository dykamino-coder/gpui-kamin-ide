import { expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector } from './transcript'
import { followActivity } from './follow-activity'
import type { CodexAgentSession } from './codex-session'

function fixture(parents: Record<string, string> = {}) {
  let parent!: (event: AgentEvent) => void
  let child!: (id: string, event: AgentEvent) => void
  const stream = {
    events: {
      subscribe: (cb: typeof parent) => {
        parent = cb
      },
    },
    subagents: {
      subscribe: (cb: typeof child) => {
        child = cb
      },
      parentOf: (id: string) => parents[id],
      get ids() {
        return Object.keys(parents)
      },
    },
  } as unknown as CodexAgentSession
  const projector = new CodexTranscriptProjector()
  const rows: unknown[] = []
  const childRows: Array<[string, AgentEvent]> = []
  followActivity(
    stream,
    (e) => rows.push(...projector.project(e)),
    (id, e) => childRows.push([id, e]),
  )
  const activity = (kind: string, thread = 'reader') =>
    parent({
      kind: 'notice',
      level: 'info',
      threadId: 'parent',
      at: 42,
      turnId: 'p',
      message: kind,
      activity: { thread, id: thread + '-' + kind, who: 'root/' + thread, kind },
    })
  const end = (status: 'failed' | 'interrupted' | 'completed', id = 'reader') =>
    child(id, { kind: 'turn.completed', threadId: id, turnId: 'sub', at: 45, status })
  return { rows, childRows, activity, end }
}

// A v1 runtime (collabAgentToolCall only) reports no subAgentActivity: each
// child turn's end is the notice, given to the thread that spawned the child.
it.each(['completed', 'interrupted'] as const)('ends a v1 child %s in the transcript of its own parent', (status) => {
  const { rows, childRows, end } = fixture({ v1: 'parent', nested: 'v1' })
  end(status, 'v1')
  expect(rows.at(-1)).toMatchObject({
    subtype: 'task_notification',
    task_id: 'v1',
    status: status === 'completed' ? 'completed' : 'stopped',
  })
  end(status, 'nested')
  const [owner, notice] = childRows.at(-1)!
  expect(owner).toBe('v1')
  expect(notice).toMatchObject({ kind: 'notice', threadId: 'v1', activity: { thread: 'nested', kind: status } })
})

it('names the one thread a spawn started on its receipt, as Claude’s background Agent does', () => {
  const projector = new CodexTranscriptProjector()
  const spawn = (agents: string[]) =>
    projector.project({
      kind: 'tool.completed',
      threadId: 't',
      at: 1,
      id: 'call-' + agents.length,
      turnId: 'turn',
      tool: { source: 'builtin', name: 'agent:spawnAgent' },
      input: { agents },
      status: 'completed',
      output: [{ type: 'text', text: 'agent_id: x' }],
    })
  const result = (rows: ReturnType<typeof spawn>, i: number) =>
    (rows[i]?.message?.content as unknown as Array<Record<string, unknown>>)[0]
  expect(result(spawn(['child']), 1)).toMatchObject({ type: 'tool_result', asyncAgentId: 'child' })
  // Several threads from one spawn: one card per thread, each naming its own.
  const both = spawn(['a', 'b'])
  expect(both).toHaveLength(4)
  expect([result(both, 1), result(both, 3)]).toMatchObject([
    { tool_use_id: 'call-2:0', asyncAgentId: 'a' },
    { tool_use_id: 'call-2:1', asyncAgentId: 'b' },
  ])
})

it.each([
  ['interrupted', 'stopped'],
  ['failed', 'failed'],
] as const)('reports a confirmed child %s once even without a parent notice', (kind, status) => {
  const { rows, activity, end } = fixture()
  activity('started')
  activity('started', 'other')
  end(kind)
  expect(rows).toHaveLength(5)
  expect(rows.at(-1)).toMatchObject({ subtype: 'task_notification', task_id: 'reader', status, sessionId: 'parent' })
  activity(kind)
  end(kind)
  expect(rows).toHaveLength(5)
  activity('completed', 'other')
  expect(rows).toHaveLength(6)
})

it('honours the parent result and ignores unrelated or intermediate child turns', () => {
  const { rows, activity, end } = fixture()
  activity('started')
  end('interrupted', 'unrelated')
  end('completed')
  expect(rows).toHaveLength(2)
  activity('completed')
  end('failed')
  expect(rows).toHaveLength(3)
  expect(rows.at(-1)).toMatchObject({ task_id: 'reader', status: 'completed' })
})
