import { beforeEach, describe, expect, it } from 'vitest'
import { parseAgentEntries } from './useAgentTree'
import { tabAgentTrees, tabAgentHistory } from '../signals/agents'
import { partitionAgents } from '../signals/agent-partition'

const TAB = 'session-end'
let n = 0
const at = () => new Date(Date.parse('2026-12-18T10:00:00Z') + ++n * 1000).toISOString()
const spawn = (engine: string, name: string, extra: Record<string, unknown> = {}) => ({
  type: 'assistant', uuid: `a-${name}`, timestamp: at(), ...(engine === 'claude' ? {} : { engine }),
  message: { role: 'assistant', content: [{ type: 'tool_use', id: `call-${name}`, name: 'Agent', input: { name, description: name, ...extra } }] },
})
const backgroundEcho = (name: string) => ({
  type: 'user', uuid: `r-${name}`, timestamp: at(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `call-${name}`, asyncAgentId: `agent-${name}`, content: 'started' }] },
})
const switchTo = (engine: string, fromEngine: string) => ({
  type: 'system', subtype: 'engine_switch', uuid: `s-${n}`, timestamp: at(), engine, fromEngine, model: 'm', content: '→ m',
})
const panel = () => partitionAgents(tabAgentTrees.value.get(TAB), tabAgentHistory.value.get(TAB) ?? [])
const agents = () => [...tabAgentTrees.value.get(TAB)!.pendingAgentCalls.values()]

beforeEach(() => {
  tabAgentTrees.value = new Map()
  tabAgentHistory.value = new Map()
})

describe('agents end with the session of the engine that spawned them', () => {
  it.each([['claude', 'codex'], ['codex', 'antigravity'], ['antigravity', 'claude']])(
    '%s agents still open when the chat moves to %s become stopped with the reason',
    (from, to) => {
      parseAgentEntries(TAB, [
        spawn(from, 'foreground'),
        spawn(from, 'background', { run_in_background: true }), backgroundEcho('background'),
        spawn(from, 'teammate', { team_name: 'crew' }),
      ])
      expect(panel().active.count).toBe(3)
      parseAgentEntries(TAB, [switchTo(to, from)])
      expect(panel().active.count).toBe(0)
      expect(panel().completed.count).toBe(3)
      for (const agent of agents()) {
        expect(agent.status).toBe('stopped')
        expect(agent.endReason).toMatch(/^Ended with the .+ session: the chat moved to .+$/)
      }
    },
  )

  it('keeps agents running through a model change within one engine and ends only the engine being left', () => {
    parseAgentEntries(TAB, [spawn('claude', 'old'), switchTo('claude', 'claude')])
    expect(panel().active.count).toBe(1)
    parseAgentEntries(TAB, [switchTo('codex', 'claude'), spawn('codex', 'fresh')])
    expect(agents().map(a => [a.name, a.status])).toEqual([['old', 'stopped'], ['fresh', 'running']])
    expect(panel().active.count).toBe(1)
  })

  it('does not overwrite a terminal state the agent already reported', () => {
    parseAgentEntries(TAB, [spawn('claude', 'finished'), {
      type: 'user', uuid: 'done', timestamp: at(),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-finished', content: 'ok' }] },
    }, switchTo('codex', 'claude')])
    const agent = [...tabAgentTrees.value.get(TAB)!.pendingAgentCalls.values()][0]
    expect(agent.status).toBe('done')
    expect(agent.endReason).toBeUndefined()
  })
})
