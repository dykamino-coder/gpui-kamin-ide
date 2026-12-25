import { expect, it } from 'vitest'
import { projectAgentReplayRow, projectForTools } from '@kamin/bridge-client/session/tools-projection'
import { createAgentTree, parseAgentEntriesInto } from './useAgentTree'

it.each([undefined, 'Reviewer'])('keeps parallel agents distinct in live and replay panels (name=%s)', name => {
  const calls = ['a', 'b'].map(id => ({
    type: 'tool_use', id, name: 'Agent', input: { name, description: 'Reviewer', subagent_type: 'reviewer' },
  }))
  const receipts = calls.map(({ id }) => ({
    type: 'tool_result', tool_use_id: id, asyncAgentId: 'child-' + id, content: 'Created the following subagent:',
  }))
  const entries = [
    { type: 'assistant', message: { content: calls } },
    { type: 'user', message: { content: receipts } },
    { type: 'system', subtype: 'task_notification', task_id: 'child-b', status: 'failed' },
    { type: 'system', subtype: 'task_notification', task_id: 'child-a', status: 'completed' },
  ]
  const projected = projectForTools(entries)
  for (const rows of [entries, projected, projected.map(projectAgentReplayRow)]) {
    const tree = createAgentTree()
    parseAgentEntriesInto(tree, rows.slice(0, 2))
    const states = () => [...tree.standaloneAgents.values()].map(a => [a.agentId, a.status])
    expect(states()).toEqual([['child-a', 'running'], ['child-b', 'running']])
    parseAgentEntriesInto(tree, rows.slice(2, 3))
    expect(states()).toEqual([['child-a', 'running'], ['child-b', 'error']])
    parseAgentEntriesInto(tree, rows.slice(3))
    parseAgentEntriesInto(tree, rows)
    expect(states()).toEqual([['child-a', 'done'], ['child-b', 'error']])
  }
})
