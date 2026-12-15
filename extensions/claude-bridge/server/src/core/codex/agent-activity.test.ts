import { expect, it } from 'vitest'
import type { AgentEvent } from '../../shared/agent-events'
import { CodexTranscriptProjector } from './transcript'
import { followActivity } from './follow-activity'
import type { CodexAgentSession } from './codex-session'

function fixture() {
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
    },
  } as unknown as CodexAgentSession
  const projector = new CodexTranscriptProjector()
  const rows: unknown[] = []
  followActivity(
    stream,
    (e) => rows.push(...projector.project(e)),
    () => {},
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
  return { rows, activity, end }
}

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
