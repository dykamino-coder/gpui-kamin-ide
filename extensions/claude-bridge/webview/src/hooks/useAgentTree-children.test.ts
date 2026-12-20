// Agent tree from a live Claude CLI 2.1.336 run with teammates, reduced to the
// fields the tree reads: a shut-down teammate, a teammate that spawned an
// unnamed child of its own, and the models the journals name.
import { beforeEach, expect, it } from 'vitest'
import { createAgentTree, parseAgentEntriesInto } from './useAgentTree'
import { adoptChildTranscript } from './child-agents'
import { partitionAgents } from '../signals/agent-partition'
import type { AgentInfo, AgentTreeState } from '../signals/agents'

const NOTE = 'IMPORTANT: This is NOT from your user — it came from a different Claude session.'
let n = 0
const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, (n += 1))).toISOString()
const spawn = (id: string, input: Record<string, unknown>) => ({
  type: 'assistant', uuid: `s-${id}`, timestamp: at(),
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: 'general-purpose', prompt: 'x', ...input } }] },
})
const teammateReceipt = (id: string, name: string, file: string) => ({
  type: 'user', uuid: `r-${id}`, timestamp: at(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `Spawned successfully.\nagent_id: ${file}\nname: ${name}\nThe agent is now running and will receive instructions via mailbox.` }] }] },
})
const finished = (id: string, file: string, model?: string) => ({
  type: 'user', uuid: `f-${id}`, timestamp: at(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `done\nagentId: ${file}` }] }] },
  toolUseResult: { status: 'completed', agentId: file, agentType: 'general-purpose', ...(model ? { resolvedModel: model } : {}) },
})
const delivery = (...messages: string[]) => ({
  type: 'user', uuid: `d-${n}`, timestamp: at(),
  message: { role: 'user', content: `Another Claude session sent a message:\n${messages.join('\n\n')}\n\n${NOTE}` },
})
const tm = (id: string, body: unknown) => `<teammate-message teammate_id="${id}"${id === 'system' ? '' : ' color="blue"'}>\n${typeof body === 'string' ? body : JSON.stringify(body)}\n</teammate-message>`
const answer = (model: string, text: string) => ({ type: 'assistant', uuid: `a-${n += 1}`, isSidechain: true, message: { role: 'assistant', model, content: [{ type: 'text', text }] } })

const all = (tree: AgentTreeState): AgentInfo[] => {
  const p = partitionAgents(tree, [])
  return [p.active, p.completed].flatMap((side) => [...side.teams.flatMap((t) => t.members), ...side.solo])
}

let tree: AgentTreeState
beforeEach(() => { tree = createAgentTree() })

it('never turns a team runtime notice into an agent; the shut-down teammate shows its own end', () => {
  const rows = [
    spawn('toolu_c', { name: 'child-c', description: 'child-c sleep and echo' }),
    teammateReceipt('toolu_c', 'child-c', 'child-c@session-f27b'),
    delivery(
      tm('system', { type: 'teammate_terminated', message: 'child-c has shut down.' }),
      tm('child-c', { type: 'shutdown_approved', requestId: 'shutdown-1@child-c', from: 'child-c' }),
    ),
  ]
  parseAgentEntriesInto(tree, rows)
  // The same rows again, as a replay or an engine switch delivers them.
  parseAgentEntriesInto(tree, rows)
  expect(all(tree).map((a) => [a.name, a.status])).toEqual([['child-c', 'terminated']])
})

it('adopts a child spawned inside a teammate transcript, at any depth, with the models the journals name', () => {
  parseAgentEntriesInto(tree, [
    spawn('toolu_e', { name: 'child-e', description: 'child-e nested call' }),
    teammateReceipt('toolu_e', 'child-e', 'child-e@session-f27b'),
  ])
  const teammate = all(tree)[0]!
  // The teammate's own file (named in its meta): its model, a refused named spawn, then an unnamed one that finished.
  expect(adoptChildTranscript(tree, { name: 'child-e', fileId: 'agent-achild-e-be6ce92f6511823d' }, [
    answer('claude-haiku-5-5', 'starting'),
    spawn('toolu_f1', { name: 'child-f', description: 'child-f' }),
    { type: 'user', uuid: 'err', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_f1', is_error: true, content: 'Teammates cannot spawn other teammates' }] } },
    spawn('toolu_f2', { description: 'Reply with ZETA' }),
    finished('toolu_f2', 'a5965bac9c3a08a76', 'claude-haiku-5-5'),
    { type: 'assistant', uuid: 'msg', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_m', name: 'SendMessage', input: { recipient: 'team-lead', content: 'EPSILON' } }] } },
    { type: 'user', uuid: 'lead', message: { role: 'user', content: tm('team-lead', 'thanks') } },
  ])).toBe(true)
  expect(teammate.model).toBe('claude-haiku-5-5')
  const nested = all(tree).find((a) => a.id === 'toolu_f2')!
  expect(nested).toMatchObject({ parentId: teammate.id, status: 'done', model: 'claude-haiku-5-5', agentId: 'a5965bac9c3a08a76' })
  expect(all(tree).find((a) => a.id === 'toolu_f1')).toMatchObject({ parentId: teammate.id, status: 'error' })
  // Messages to and from the lead inside a child's file are no agents.
  expect(all(tree).map((a) => a.name)).not.toContain('team-lead')
  // One level deeper: the nested child's own file spawns again.
  adoptChildTranscript(tree, { name: 'general-purpose', fileId: 'agent-a5965bac9c3a08a76', call: 'toolu_f2' }, [spawn('toolu_g', { description: 'Grandchild' })])
  expect(all(tree).find((a) => a.id === 'toolu_g')).toMatchObject({ parentId: 'toolu_f2', status: 'running' })
})

it('shows no model where the journal names none', () => {
  parseAgentEntriesInto(tree, [spawn('toolu_x', { description: 'No model named' }), finished('toolu_x', 'ax')])
  expect(all(tree)[0]!.model).toBeUndefined()
  parseAgentEntriesInto(tree, [spawn('toolu_y', { description: 'Resolved' }), finished('toolu_y', 'ay', 'claude-haiku-5-5')])
  expect(all(tree).find((a) => a.id === 'toolu_y')!.model).toBe('claude-haiku-5-5')
})
