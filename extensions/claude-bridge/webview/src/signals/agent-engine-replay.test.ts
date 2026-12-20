import { afterEach, expect, it } from 'vitest'
import { projectForTools } from '@kamin/bridge-client/session/tools-projection'
import { parseAgentEntries } from '../hooks/useAgentTree'
import { beginAgentReplay, publishAgentReplay, stageAgentEntries } from './agent-replay'
import { clearAgentTabState, tabAgentTrees } from './agents'
import { partitionAgents } from './agent-partition'

const tab = 'engine-history'
const panel = () => partitionAgents(tabAgentTrees.value.get(tab), [])
afterEach(() => clearAgentTabState(tab))

// One conversation after two engine switches. The launch, receipt and
// notification can each be in a different page of the unified transcript.
const engines = ['claude', 'codex', 'antigravity']
const rows = engines.flatMap((engine, index) => {
  const id = 'tool-' + index
  const child = 'child-' + index
  const claude = engine === 'claude'
  const content = engine === 'codex'
    ? [{ type: 'text', text: 'Subagent root/reader started' }]
    : 'Created the following subagent:'
  const receipt = claude
    ? { content: 'Async agent launched successfully.\nagentId: ' + child }
    : { asyncAgentId: child, content }
  const call = { type: 'tool_use', name: 'Agent', id, input: { description: 'reader' } }
  const result = { type: 'tool_result', tool_use_id: id, ...receipt }
  return [
    { type: 'assistant', message: { content: [call] } },
    { type: 'user', message: { content: [result] } },
    claude
      ? { type: 'user', message: { content: '<task-notification><task-id>' + child + '</task-id><status>completed</status></task-notification>' } }
      : { type: 'system', subtype: 'task_notification', task_id: child, status: 'completed' },
  ]
}).map((row, i) => ({ ...row, _ord: i + 1, uuid: 'row-' + i, timestamp: new Date(i * 1000).toISOString() }))

it.each(['chat', 'tools'])('waits for a terminal notice from the same child (%s)', view => {
  const feed = (items: unknown[]) => parseAgentEntries(tab, view === 'tools' ? projectForTools(items) : items)
  for (const index of engines.keys()) {
    const start = index * 3
    feed(rows.slice(start, start + 2))
    const notice = (status: string) => index === 0
      ? { type: 'user', message: { content: '<task-notification><task-id>child-0</task-id><status>' + status + '</status></task-notification>' } }
      : { type: 'system', subtype: 'task_notification', task_id: 'child-' + index, status }
    feed([notice('running')])
    if (!index) feed([{ type: 'user', message: { content:
      '<task-notification><task-id>child-0</task-id></task-notification>' +
      '<task-notification><task-id>other</task-id><status>completed</status></task-notification>' } }])
    expect.soft(panel().active.solo.map(a => a.agentId)).toEqual(['child-' + index])
    feed([notice('stopped'), notice('completed')])
    expect.soft(panel().completed.solo.find(a => a.agentId === 'child-' + index)?.status).toBe('stopped')
  }
})

it.each(['chat', 'tools'])('keeps each child in the correct panel after engine changes and replay (%s)', view => {
  const entries = view === 'tools' ? projectForTools(rows) : rows
  for (const index of engines.keys()) {
    const start = index * 3
    parseAgentEntries(tab, entries.slice(start, start + 2))
    expect(panel().active.solo.map(a => a.agentId)).toEqual(['child-' + index])
    parseAgentEntries(tab, entries.slice(start + 2, start + 3))
    expect(panel().active.count).toBe(0)
    expect(panel().completed.count).toBe(index + 1)
  }
  const generation = beginAgentReplay(tab)
  for (const entry of [...entries].reverse()) stageAgentEntries(tab, [entry])
  expect(publishAgentReplay(tab, generation)).toBe(true)
  expect(panel().active.count).toBe(0)
  expect(panel().completed.solo.map(a => a.agentId).sort()).toEqual(['child-0', 'child-1', 'child-2'])
})
