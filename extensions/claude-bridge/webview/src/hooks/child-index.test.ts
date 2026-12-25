// The server's child index (server core/pty/child-agent-index.ts) reaches the
// panel whichever transcript is open. Records come parents first, each with the
// rows of the agents it spawned, the shape every engine's journal projects to.
import { beforeEach, expect, it } from 'vitest'
import { createAgentTree, parseAgentEntriesInto } from './useAgentTree'
import { adoptChildIndex } from './child-agents'
import { partitionAgents } from '../signals/agent-partition'
import type { AgentInfo, AgentTreeState } from '../signals/agents'
import type { ChildAgentRecord } from '../signals/agent-tree-types'

const spawn = (id: string, description: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id, input: { description } }] } })
const launched = (call: string, child: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: call, asyncAgentId: child, content: 'Async agent launched' }] } })
const ended = (child: string, status: string) => ({ type: 'system', subtype: 'task_notification', task_id: child, status })

const all = (tree: AgentTreeState): AgentInfo[] => {
  const p = partitionAgents(tree, [])
  return [p.active, p.completed].flatMap((side) => [...side.teams.flatMap((t) => t.members), ...side.solo])
}

let tree: AgentTreeState
beforeEach(() => { tree = createAgentTree() })

const records: ChildAgentRecord[] = [
  { id: 'c1', parent: null, call: 'call-c1', type: 'default', model: 'gpt-6.3-astra', state: 'running', rows: [spawn('call-g1', 'grandchild'), launched('call-g1', 'g1'), spawn('call-g2', 'second'), launched('call-g2', 'g2'), ended('g2', 'completed')] },
  { id: 'g1', parent: 'c1', call: 'call-g1', model: 'gpt-6.2-sol', state: 'running', rows: [spawn('call-x', 'great-grandchild'), launched('call-x', 'x')] },
  { id: 'g2', parent: 'c1', call: 'call-g2', state: 'completed' },
  { id: 'x', parent: 'g1', call: 'call-x', state: 'stopped' },
]

it('shows every child at any depth with parent, model and state, without its parent’s transcript open', () => {
  parseAgentEntriesInto(tree, [spawn('call-c1', 'child'), launched('call-c1', 'c1')])
  expect(adoptChildIndex(tree, records)).toBe(true)
  const by = (id: string) => all(tree).find((a) => a.id === id)!
  expect(by('call-c1')).toMatchObject({ status: 'running', model: 'gpt-6.3-astra', agentType: 'default' })
  expect(by('call-g1')).toMatchObject({ parentId: 'call-c1', status: 'running', model: 'gpt-6.2-sol' })
  expect(by('call-g2')).toMatchObject({ parentId: 'call-c1', status: 'done' })
  expect(by('call-x')).toMatchObject({ parentId: 'call-g1', status: 'stopped' })
  // The same index again (every update resends it whole) changes nothing.
  const before = JSON.stringify(all(tree))
  adoptChildIndex(tree, records)
  expect(JSON.stringify(all(tree))).toBe(before)
  expect(all(tree)).toHaveLength(4)
})

it('places a running child whose spawn lies outside the loaded history', () => {
  adoptChildIndex(tree, records)
  const root = all(tree).find((a) => a.agentId === 'c1')!
  expect(root).toMatchObject({ id: 'call-c1', status: 'running' })
  expect(root).not.toHaveProperty('parentId')
  expect(all(tree).find((a) => a.id === 'call-x')).toMatchObject({ parentId: 'call-g1' })
  // A child no transcript links is not resurrected as running.
  const lone = createAgentTree()
  expect(adoptChildIndex(lone, [{ id: 'old', parent: null, state: 'unknown' }])).toBe(false)
})

// INC-2026-0186: after Reconnect the server ends the agents of the stopped
// engine process; the panel shows them ended with that reason, not RUNNING.
it('ends a running agent whose engine process stopped, with the reason the index states', () => {
  parseAgentEntriesInto(tree, [spawn('call-a', 'sleeper'), launched('call-a', 'a'), spawn('call-b', 'other'), launched('call-b', 'b')])
  const reason = 'Ended when the engine process that ran it stopped (the chat was reconnected or restarted)'
  adoptChildIndex(tree, [
    { id: 'a', parent: null, call: 'call-a', state: 'stopped', endReason: reason },
    { id: 'b', parent: null, call: 'call-b', state: 'running' },
  ])
  const by = (id: string) => all(tree).find((agent) => agent.id === id)!
  expect(by('call-a')).toMatchObject({ status: 'stopped', endReason: reason })
  expect(by('call-b').status).toBe('running')
  expect(by('call-b').endReason).toBeUndefined()
})