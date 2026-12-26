// INC-2026-0184: the Agents panel through its real data path. A switch hands
// the panel the transcript again as a replay, which is staged, projected and
// published as one tree. The engine_switch marker must survive that path, so
// the agents of the engine left end there too, not only in the live reducer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
import { projectForTools } from '@kamin/bridge-client/session/tools-projection'
import { resetConnectionReconciliation } from '../signals/tab-connection-reconcile'
import { useBridgeListeners } from './useBridgeListeners'
import { tabJsonlLive, tabAgentTrees, tabAgentHistory } from '../signals/agents'
import { archivedAgents, partitionAgents } from '@kamin/bridge-client/chat-view'
import { newAgentTree } from '../signals/agent-lifecycle'
import { segmentIndexByTab } from '../signals/all-segments'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const TAB = 'a'
let listeners: Map<string, (...args: any[]) => void>
beforeEach(() => {
  resetConnectionReconciliation()
  listeners = new Map()
  vi.useFakeTimers()
  tabAgentTrees.value = new Map()
  tabJsonlLive.value = new Set()
  tabAgentHistory.value = new Map()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'agents')
})
afterEach(() => { for (const cleanup of effects.splice(0)) cleanup(); vi.clearAllTimers(); vi.useRealTimers() })

let ord = 0
const row = (fields: Record<string, unknown>) => ({ uuid: `r${++ord}`, _ord: ord, timestamp: new Date(ord * 1000).toISOString(), ...fields })
// The shapes the stand recorded: a named Claude agent is spawned and keeps running after its receipt.
const spawn = (name: string, engine?: string) => [
  row({ type: 'assistant', ...(engine ? { engine } : {}), message: { content: [{ type: 'tool_use', name: 'Agent', id: `toolu_${name}`, input: { name, description: name, subagent_type: 'general-purpose' } }] } }),
  row({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${name}`, content: [{ type: 'text', text: `Spawned successfully.\nagent_id: a${name}-1\nname: ${name}\nThe agent is now running.` }] }] } }),
]
const marker = (from: string, engine: string) => row({ type: 'system', subtype: 'engine_switch', fromEngine: from, engine, content: '→' })

const entries = (batch: unknown[]) => listeners.get('onJsonlEntries')!(TAB, projectForTools(batch))
const replay = async (transcript: unknown[]) => {
  listeners.get('onJsonlStatus')!(TAB, { status: 'watching', replayComplete: false })
  // Replay pages arrive newest first.
  for (let end = transcript.length; end > 0; end -= 3) entries(transcript.slice(Math.max(0, end - 3), end))
  listeners.get('onJsonlStatus')!(TAB, { status: 'watching', replayComplete: true })
  await Promise.resolve()
}
// The server's segment index of the same transcript, in the shape
// server/src/core/pty/agent-history-index.test.ts asserts SegmentIndexBuilder
// and ChildAgentIndex give: the bounded agent rows, and a child record per
// teammate journal, ended at the marker of a switch away from its engine.
const boundaries = async (transcript: any[]) => {
  const agentRows: unknown[] = []
  const childAgents: unknown[] = []
  const spawns = new Map<string, { row: any; engine: string; end?: any }>()
  for (const entry of transcript) {
    const use = entry.message?.content?.[0]
    if (entry.type === 'assistant' && use?.name === 'Agent') spawns.set(use.id, { row: entry, engine: entry.engine ?? 'claude' })
    if (entry.subtype === 'engine_switch')
      for (const spawn of spawns.values()) if (!spawn.end && spawn.engine !== entry.engine)
        spawn.end = { type: 'system', subtype: 'engine_switch', engine: entry.engine, fromEngine: entry.fromEngine, timestamp: entry.timestamp }
  }
  for (const [call, { row, end }] of spawns) {
    const { name } = row.message.content[0].input
    agentRows.push({ type: 'assistant', ...(row.engine && { engine: row.engine }), timestamp: row.timestamp, message: { content: [{ type: 'tool_use', name: 'Agent', id: call, input: { name, description: name, subagent_type: 'general-purpose' } }] } })
    agentRows.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: call, is_error: false, content: `Spawned successfully\nname: ${name}` }] }, toolUseResult: { agentId: `a${name}-1` } })
    if (end) agentRows.push(end)
    childAgents.push({ id: `a${name}-1`, parent: null, call, model: 'claude-opus-5-5', state: end ? 'stopped' : 'running', ...(end && { endedAt: end.timestamp }) })
  }
  listeners.get('onBoundaries')!(TAB, { boundaries: [], counts: [0], agentRows, childAgents })
}
const panel = () => {
  // What AgentsToolPanel partitions: the live tree, its history and the server index's finished agents.
  const { agentRows, childAgents } = segmentIndexByTab.value.get(TAB) ?? {}
  const archived = archivedAgents(agentRows, childAgents, newAgentTree())
  const { active, completed } = partitionAgents(tabAgentTrees.value.get(TAB), [...tabAgentHistory.value.get(TAB) ?? [], ...archived])
  return { active: active.count, completed: completed.count, ended: [...completed.solo].map(a => `${a.name}:${a.status}:${a.endReason}`).sort() }
}
const ended = (engine: string, to: string) => [`sleeper1:stopped:Ended with the ${engine} session: the chat moved to ${to}`, `sleeper2:stopped:Ended with the ${engine} session: the chat moved to ${to}`]

// After a switch the page gets only the rows it lacks (#1862): the window replay
// is the marker alone, the tree is rebuilt from it, and the server's index is
// what brings the earlier spawns back. The stand recorded this order.
const windowReplay = async (rows: unknown[]) => {
  listeners.get('onJsonlStatus')!(TAB, { status: 'watching', replayComplete: false })
  entries(rows)
  listeners.get('onJsonlStatus')!(TAB, { status: 'watching', replayComplete: true })
  await Promise.resolve()
}

it('ends the Claude agents on the switch the stand recorded: the marker alone, then the server index', async () => {
  const before = [...spawn('sleeper1'), ...spawn('sleeper2')]
  await replay(before)
  await boundaries(before)
  expect(panel().active).toBe(2)
  const switched = [...before, marker('claude', 'codex')]
  await windowReplay(switched.slice(-1))
  await boundaries(switched)
  expect(panel()).toEqual({ active: 0, completed: 2, ended: ended('Claude', 'ChatGPT') })
  const back = [...switched, marker('codex', 'claude')]
  await windowReplay(back.slice(-1))
  await boundaries(back)
  expect(panel()).toMatchObject({ active: 0, completed: 2 })
})

it('ends the Claude agents a switch to ChatGPT left, through the replay, a reopen and the switch back', async () => {
  const before = [...spawn('sleeper1'), ...spawn('sleeper2')]
  entries(before)
  expect(panel().active).toBe(2)
  const switched = [...before, marker('claude', 'codex')]
  await boundaries(before)
  expect(panel().active).toBe(2)
  await replay(switched)
  await boundaries(switched)
  expect(panel()).toEqual({ active: 0, completed: 2, ended: ended('Claude', 'ChatGPT') })
  await replay(switched) // reopen: the same transcript again
  await boundaries(switched)
  expect(panel()).toEqual({ active: 0, completed: 2, ended: ended('Claude', 'ChatGPT') })
  const back = [...switched, marker('codex', 'claude')]
  entries(back.slice(-1)) // back to Claude: those processes are gone, nothing revives
  await boundaries(back)
  expect(panel()).toMatchObject({ active: 0, completed: 2 })
})

it('ends a ChatGPT spawn on the switch to Claude after a replay, by the engine the spawn row carries', async () => {
  ord = 100
  await replay([...spawn('sleeper1', 'codex'), ...spawn('sleeper2', 'codex'), marker('codex', 'claude')])
  expect(panel()).toEqual({ active: 0, completed: 2, ended: ended('ChatGPT', 'Claude') })
})
