import { expect, it } from 'vitest'
import { projectForTools } from '../../shared/tools-projection'
import { jsonlEntriesByTab } from './jsonl'
import { activeTabId } from './tabs'
import { activePlan } from './plan'
import { activeTodos } from './todos'
import { projectPlanTodoEntries } from './jsonl-project'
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
  user([result('tc2', [{ type: 'text', text: 'Task #18 created successfully: Second' }])]),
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
