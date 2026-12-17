import { expect, it } from 'vitest'
import { projectForTools } from '@kamin/bridge-client/session/tools-projection'
import { jsonlEntriesByTab } from './jsonl'
import { activeTabId } from './tabs'
import { activePlan } from './plan'
import { activeTodos } from './todos'
import { clearJsonlEntries } from './jsonl'
import { projectPlanTodoEntries, projectTabTasks } from './jsonl-project'
import { recordToolUsage, toolUsageForTab } from './tool-usage'
import { createAgentTree, parseAgentEntriesInto } from '../hooks/useAgentTree'
import type { JsonlEntryData } from '../types/jsonl'

// The host sends the tools panels a projection of each transcript batch instead
// of the whole (five panels used to get every transcript whole at each start).
// What each panel shows must not change: the real readers get the full and the
// projected transcript and must agree.

let uid = 0
const at = () => `2026-12-10T00:00:${String(uid).padStart(2, '0')}Z`
const asst = (blocks: unknown[]): JsonlEntryData =>
  ({ type: 'assistant', uuid: `a${uid++}`, timestamp: at(), message: { role: 'assistant', content: blocks } }) as never
const user = (content: unknown, extra: Record<string, unknown> = {}): JsonlEntryData =>
  ({ type: 'user', uuid: `u${uid++}`, timestamp: at(), message: { role: 'user', content }, ...extra }) as never
const use = (name: string, input: unknown, id: string) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: unknown, isError = false) =>
  ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) })

const transcript: JsonlEntryData[] = [
  user('Plan the parser and spawn helpers'),
  asst([{ type: 'thinking', thinking: 'long thought '.repeat(500) }, { type: 'text', text: 'prose '.repeat(500) }]),
  asst([use('TaskCreate', { subject: 'Build parser', description: 'x' }, 'tc1')]),
  user([result('tc1', 'Task #17 created successfully: Build parser')]),
  asst([use('Read', { file_path: '/big/file' }, 'rd1'), use('Write', { file_path: '/f', content: 'W'.repeat(80_000) }, 'wr1')]),
  user([result('rd1', 'R'.repeat(200_000)), result('wr1', 'denied', true)]),
  asst([use('TaskUpdate', { taskId: '17', status: 'in_progress' }, 'tu2'), use('mcp__x__TaskCreate', { subject: 'Second' }, 'tc2')]),
  user([result('tc2', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } }, { type: 'text', text: 'Task #18 created successfully: Second' }])]),
  asst([use('TodoWrite', { todos: [{ content: 'do a', status: 'in_progress' }, { content: 'do b', status: 'pending' }] }, 'td1')]),
  asst([use('TeamCreate', { team_name: 'crew', description: 'helpers' }, 'tm1')]),
  asst([use('Agent', { name: 'be', description: 'backend', team_name: 'crew', subagent_type: 'general' }, 'ag1'),
    use('Agent', { description: 'solo look', subagent_type: 'Explore' }, 'ag2'),
    use('Agent', { name: 'bg', description: 'background' }, 'ag3')]),
  user([result('ag1', [{ type: 'text', text: 'Spawned successfully.\nagent_id: be@crew\nname: be\nreceive instructions via mailbox' }])],
    { toolUseResult: { status: 'teammate_spawned', agentType: 'general', bulky: 'B'.repeat(50_000) } }),
  user([result('ag2', [{ type: 'text', text: 'Found it. '.repeat(200) }])],
    { toolUseResult: { status: 'completed', totalTokens: 1200, totalToolUseCount: 4, totalDurationMs: 900, content: 'C'.repeat(50_000) } }),
  user([result('ag3', 'Async agent launched successfully. agentId: bg42 (internal)')]),
  user(`Another Claude session sent a message:\n<teammate-message teammate_id="be" color="blue">\n${JSON.stringify({ type: 'idle_notification', from: 'be', idleReason: 'available' })}\n</teammate-message>`),
  user([{ type: 'text', text: '<task-notification><task-id>bg42</task-id><status>completed</status></task-notification>' }]),
  asst([use('Bash', { command: 'ls' }, 'bh1')]),
  user([result('bh1', 'file1\nfile2')]),
  { type: 'system', subtype: 'compact_boundary', uuid: 's1', timestamp: at() } as never,
  asst([{ type: 'text', text: 'Done.' }]),
]

const panels = (entries: JsonlEntryData[], tab: string) => {
  activeTabId.value = tab
  jsonlEntriesByTab.value = new Map([[tab, projectPlanTodoEntries(entries)]])
  recordToolUsage(tab, entries)
  const tree = createAgentTree()
  parseAgentEntriesInto(tree, entries)
  const usage = toolUsageForTab(tab).map(({ name, count, failed }) => ({ name, count, failed }))
  return JSON.parse(JSON.stringify({
    plan: activePlan.value, todos: activeTodos.value, usage,
    teams: [...tree.teams.values()].map((team) => ({ ...team, agents: [...team.agents.values()] })),
    standalone: [...tree.standaloneAgents.values()],
    agentIds: [...tree.agentIdToAgent.keys()],
  }), (key, value) => (key === 'ts' ? undefined : value)) // the parse time, not a transcript fact
}

it('keeps task ids in later text blocks without retaining adjacent payloads', () => {
  const bulk = 'x'.repeat(200_000)
  const entries = [
    asst([use('TaskCreate', { subject: 'probe' }, 'c'), use('Agent', { prompt: bulk }, 'a')]),
    user([result('c', [
      { type: 'text', text: 'notice' },
      { type: 'text', text: 'Task #83 created successfully: probe' },
      { type: 'image', source: { type: 'base64', data: bulk } },
    ]), result('a', 'agent_id: a' + bulk)]),
    asst([use('TaskUpdate', { taskId: '83', status: 'completed' }, 'u')]),
  ]
  for (const [i, batch] of [entries, projectForTools(entries)].entries()) {
    const kept = projectPlanTodoEntries(batch)
    expect(panels(batch, 'mixed-' + i).plan.tasks)
      .toMatchObject([{ id: '83', status: 'completed' }])
    expect(JSON.stringify(kept).length).toBeLessThan(1500)
  }
})

it('drops agent prompts and media before fan-out while preserving task and agent results', () => {
  const bulk = 'x'.repeat(200_000)
  const entries = [
    asst([use('TaskCreate', { subject: 'probe' }, 'c'), use('Agent', { name: 'worker', prompt: bulk }, 'a')]),
    user([result('c', [
      { type: 'image', source: { type: 'base64', data: bulk } },
      { type: 'text', text: 'Task #83 created successfully: probe' },
    ])]),
    user([result('a', 'async agent launched')], { toolUseResult: { status: 'completed' } }),
  ]
  const projected = projectForTools(entries)
  const full = panels(entries, 'media-full')
  expect(full.standalone[0].status).toBe('running')
  expect(full.plan.tasks[0].id).toBe('83')
  expect(JSON.stringify(projected).length).toBeLessThan(1500)
  expect(panels(projected, 'media-slim')).toEqual(full)
  expect(JSON.stringify(entries).length).toBeGreaterThan(400_000)
})

it('rolls back rejected task creation, edits and deletion in both views', () => {
  const entries = [
    asst([use('TaskCreate', { subject: 'original' }, 'c')]),
    user([result('c', 'Task #94 created successfully: original')]),
    asst([use('TaskCreate', { subject: 'rejected' }, 'bad')]),
    user([result('bad', 'denied', true)]),
    asst([use('TaskUpdate', { taskId: '94', subject: 'changed', status: 'completed' }, 'edit')]),
    user([result('edit', 'denied', true)]),
    asst([use('TaskUpdate', { taskId: '94', status: 'deleted' }, 'delete')]),
    user([result('delete', 'denied', true)]),
  ]
  for (const [i, batch] of [entries, projectForTools(entries)].entries()) {
    activeTabId.value = 'plan-rollback-' + i
    jsonlEntriesByTab.value = new Map([[activeTabId.value, i ? projectPlanTodoEntries(batch) : batch]])
    expect(activePlan.value?.tasks).toMatchObject([{ id: '94', subject: 'original', status: 'pending' }])
  }
})

it('keeps late corrections only for the owning tab until the transcript is cleared', () => {
  const failed = user([result('retry', 'denied', true)])
  const success = user([result('retry', 'ok')])
  projectTabTasks('failed', [failed])
  expect(projectTabTasks('other', [success])).toEqual([])
  expect(projectTabTasks('failed', [success])).toHaveLength(1)
  expect(projectTabTasks('failed', [success])).toEqual([])
  projectTabTasks('failed', [failed])
  clearJsonlEntries('failed')
  expect(projectTabTasks('failed', [success])).toEqual([])
})

it('keeps a correction after a failed write without retaining result bodies', () => {
  const valid = { content: 'confirmed', status: 'completed' }
  const entries = [
    asst([use('TodoWrite', { todos: [valid] }, 'fixed')]),
    user([result('fixed', 'failure', true)]),
    user([result('fixed', 'x'.repeat(200_000))]),
  ]
  for (const batch of [entries, projectForTools(entries)]) {
    const projected = projectPlanTodoEntries(batch)
    expect(JSON.stringify(projected).length).toBeLessThan(1200)
    expect(panels(batch, 'corrected').todos?.items).toEqual([valid])
  }
})

it('keeps the last valid replacement when later writes failed or contain an invalid item', () => {
  const valid = { content: 'original', status: 'pending' }
  const entries = [
    asst([use('TodoWrite', { todos: [valid] }, 'first')]),
    asst([use('mcp__user-tools__TodoWrite', { todos: [] }, 'denied')]),
    user([result('denied', 'E'.repeat(200_000), true)]),
    asst([use('TodoWrite', { todos: [{ ...valid, content: 'partial' }, { status: 'invalid' }] }, 'invalid')]),
  ]
  for (const batch of [entries, projectForTools(entries)]) {
    const projected = projectPlanTodoEntries(batch)
    expect(JSON.stringify(projected).length).toBeLessThan(2000)
    expect(panels(batch, 'todo-rollback').todos?.items).toEqual([valid])
  }
  expect(panels([...entries, asst([use('TodoWrite', { todos: [] }, 'clear')])], 'todo-clear').todos).toBeNull()
})

it('the tools panels show the same from the projection as from the whole transcript', () => {
  const projected = projectForTools(transcript)
  const full = panels(transcript, 'full')
  // The fixture exercises every panel (not an empty-equals-empty pass).
  expect(full.usage.length).toBeGreaterThanOrEqual(8)
  expect(full.usage.find((u: { name: string }) => u.name === 'Write').failed).toBe(1)
  expect(full.teams[0].agents.length).toBe(1)
  expect(full.standalone.length).toBe(2)
  expect(full.agentIds.sort()).toEqual(['be@crew', 'bg42'])
  expect(JSON.stringify(full.plan)).toContain('Build parser')
  expect(JSON.stringify(full.todos)).toContain('do b')
  expect(panels(projected, 'projected')).toEqual(full)
  // And it is a fraction of it: no prose, thinking, file contents or bulky results.
  expect(JSON.stringify(projected).length).toBeLessThan(JSON.stringify(transcript).length / 50)
})
