// A reloaded page gets the newest rows of a chat, however long the chat is.
// Todos, Plan and Agents must show what they showed before: what is older than
// those rows comes with the server's index of the whole transcript. The pages
// here are fed through their real listeners.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
import { AgentHistoryIndex, projectForTools } from '@kamin/bridge-client/transcript'
import { TaskHistoryIndex, type TaskHistory } from '@kamin/bridge-contracts/task-history-index'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { partitionAgents } from '../signals/agent-partition'
import { tabAgentHistory, tabAgentTrees, tabJsonlLive } from '../signals/agents'
import { dropSegmentIndex, segmentIndexByTab } from '../signals/all-segments'
import { clearJsonlEntries, jsonlEntriesByTab } from '../signals/jsonl'
import { activePlan } from '../signals/plan'
import { resetConnectionReconciliation } from '../signals/tab-connection-reconcile'
import { activeTabId } from '../signals/tabs'
import { activeTodos } from '../signals/todos'
import { archivedAgents } from './child-agents'
import { useBridgeListeners, type ToolsSection } from './useBridgeListeners'

const TAB = 'reloaded'
let index: { boundaries: []; counts: number[]; agentRows?: unknown[]; lists?: unknown; childAgents?: unknown[] }
let listeners: Map<string, (...args: any[]) => void>
let role: 'chat' | 'tools'

const closePage = () => { for (const cleanup of effects.splice(0)) cleanup() }
/** A page that was just loaded: it knows nothing of the chat. */
function openPage(panel: 'chat' | ToolsSection) {
  closePage()
  clearJsonlEntries(TAB)
  dropSegmentIndex(TAB)
  tabAgentTrees.value = new Map()
  tabAgentHistory.value = new Map()
  tabJsonlLive.value = new Set()
  resetConnectionReconciliation()
  listeners = new Map()
  role = panel === 'chat' ? 'chat' : 'tools'
  activeTabId.value = TAB
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    if (name === 'requestBoundaries') return () => { listeners.get('onBoundaries')?.(TAB, index) }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, panel)
}
const rows = (batch: unknown[]) => listeners.get('onJsonlEntries')!(TAB, role === 'tools' ? projectForTools(batch) : batch)
async function replay(window: unknown[]) {
  listeners.get('onJsonlStatus')!(TAB, { status: 'watching', replayComplete: false })
  if (window.length) rows(window)
  listeners.get('onJsonlStatus')!(TAB, { status: 'watching', replayComplete: true })
  await Promise.resolve()
}

beforeEach(() => { vi.useFakeTimers(); index = { boundaries: [], counts: [0] } })
afterEach(() => { closePage(); vi.clearAllTimers(); vi.useRealTimers() })

let ord = 0
const row = (fields: Record<string, unknown>) => ({ uuid: `r${++ord}`, _ord: ord, _pos: ord, timestamp: new Date(ord * 1000).toISOString(), ...fields }) as any
const call = (id: string, name: string, input: unknown) =>
  row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
const answer = (id: string, content: string, is_error = false) =>
  row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } })
const filler = (count: number) => Array.from({ length: count }, (_, i) => [call(`f${ord}-${i}`, 'Read', { file_path: 'a' }), answer(`f${ord}-${i}`, 'text')]).flat()

const fold = (transcript: any[]) => {
  const lists = new TaskHistoryIndex()
  for (const entry of transcript) lists.add(entry, [entry._pos, entry._pos + 1])
  return lists
}

it.each(['todos', 'chat'] as const)('the %s page shows the list written before everything it got back', async (panel) => {
  const todos = [{ content: 'Alpha', status: 'completed' }, { content: 'Beta', status: 'in_progress', activeForm: 'Doing Beta' }, { content: 'Gamma', status: 'pending' }]
  const transcript = [...filler(3), call('list', 'TodoWrite', { todos }), answer('list', 'ok'), ...filler(400)]
  openPage(panel)
  await replay(transcript)
  const before = activeTodos.value
  expect(before).toMatchObject({ completed: 1, total: 3 })
  index = { ...index, lists: fold(transcript).snapshot()! }
  openPage(panel)
  await replay(transcript.slice(-100))
  expect(activeTodos.value).toEqual(before)
  // A list written after the reload replaces it, and a refused one does not.
  rows([call('no', 'TodoWrite', { todos: [] }), answer('no', 'denied', true)])
  expect(activeTodos.value).toEqual(before)
  rows([call('next', 'TodoWrite', { todos: [{ content: 'Delta', status: 'pending' }] })])
  expect(activeTodos.value).toMatchObject({ total: 1, items: [{ content: 'Delta' }] })
})

it.each(['plan', 'chat'] as const)('the %s page shows the tasks made before everything it got back', async (panel) => {
  const transcript = [
    call('c1', 'TaskCreate', { subject: 'One', description: 'first', metadata: { a: 1, b: 2 } }), answer('c1', 'Task #21 created successfully: One'),
    call('c2', 'TaskCreate', { subject: 'Two' }), answer('c2', 'Task #22 created successfully: Two'),
    call('u1', 'TaskUpdate', { taskId: '21', status: 'in_progress', metadata: { b: null } }), answer('u1', 'Updated'),
    ...filler(300),
    call('u2', 'TaskUpdate', { taskId: '21', status: 'completed' }), answer('u2', 'Updated'),
  ]
  openPage(panel)
  await replay(transcript)
  const before = activePlan.value
  expect(before).toMatchObject({ total: 2, completed: 1, tasks: [{ id: '21', metadata: { a: 1 } }, { id: '22' }] })
  index = { ...index, lists: fold(transcript).snapshot()! }
  openPage(panel)
  await replay(transcript.slice(-50))
  expect(activePlan.value).toEqual(before)
  rows([call('u3', 'TaskUpdate', { taskId: '22', status: 'in_progress' })])
  expect(activePlan.value).toMatchObject({ total: 2, completed: 1, inProgress: 1 })
})

it('the agents page shows the agents started before everything it got back', async () => {
  const spawn = (name: string, background = false) => call(`toolu_${name}`, 'Agent', { name, description: name, subagent_type: 'general-purpose', run_in_background: background })
  const transcript = [
    spawn('done'), answer('toolu_done', 'All good\nagentId: adone-1'),
    spawn('broken'), answer('toolu_broken', 'It failed', true),
    spawn('runs', true), answer('toolu_runs', 'Async agent launched successfully.\nagentId: aruns-1'),
    ...filler(300),
  ]
  const panel = () => {
    const { agentRows, childAgents } = segmentIndexByTab.value.get(TAB) ?? {}
    const { active, completed } = partitionAgents(tabAgentTrees.value.get(TAB),
      [...tabAgentHistory.value.get(TAB) ?? [], ...archivedAgents(agentRows, childAgents)])
    const names = (side: typeof active) => side.solo.map(({ name, status }) => `${name}:${status}`).sort()
    return { active: names(active), completed: names(completed) }
  }
  openPage('agents')
  await replay([])
  rows(transcript)
  const before = panel()
  expect(before).toEqual({ active: ['runs:running'], completed: ['broken:error', 'done:done'] })
  const agents = new AgentHistoryIndex()
  for (const entry of transcript) agents.add(entry)
  index = { ...index, agentRows: agents.snapshot()!, childAgents: [{ id: 'aruns-1', parent: null, call: 'toolu_runs', state: 'running' }] }
  openPage('agents')
  await replay(transcript.slice(-100))
  expect(panel()).toEqual(before)
})

it('the page of one panel does not hold what only the others show', async () => {
  index = { ...index, agentRows: [{}], lists: fold([call('x', 'TodoWrite', { todos: [] })]).snapshot()! }
  openPage('todos')
  await replay([])
  expect(segmentIndexByTab.value.get(TAB)).toEqual({ boundaries: [], counts: [], lists: index.lists })
  openPage('toolsUsage')
  await replay([])
  expect(segmentIndexByTab.value.has(TAB)).toBe(false)
})

/** Calls and answers as a chat may bring them: refused, unanswered, answered
 *  out of order, deleted, several in one row. */
function randomTranscript(seed: number): any[] {
  let state = seed * 7919 + 1
  const pick = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n }
  const out: any[] = []
  const open: Array<[string, string]> = []
  let made = 0
  for (let i = 0; i < 60; i++) {
    const id = `t${seed}-${i}`
    const kind = pick(8)
    const status = ['pending', 'in_progress', 'completed', 'deleted'][pick(4)]
    const number = String(10 + pick(Math.max(1, made)))
    if (kind < 2) {
      open.push([id, `Task #${10 + made++} created successfully`])
      out.push(call(id, 'TaskCreate', { subject: `S${i}`, metadata: { k: i } }))
    } else if (kind < 5) {
      open.push([id, 'Updated'])
      out.push(call(id, 'TaskUpdate', { taskId: number, status, ...(pick(2) && { subject: `R${i}` }), ...(pick(2) && { metadata: { k: pick(2) ? null : i, [`m${pick(3)}`]: i } }) }))
    } else if (kind < 7) {
      open.push([id, 'ok'])
      out.push(call(id, 'mcp__tools__TodoWrite', { todos: pick(5) ? [{ content: `T${i}`, status: 'pending' }] : pick(2) ? [] : 'bad' }))
    } else out.push(...filler(1))
    if (kind < 2 || pick(4)) {
      const [answered, content] = open.splice(kind < 2 ? open.length - 1 : pick(open.length), 1)[0] ?? []
      if (answered) out.push(answer(answered, content!, kind >= 2 && pick(5) === 0))
    }
  }
  return out
}

it('gives back the same lists for any transcript and any number of rows a page kept', () => {
  openPage('chat')
  const shown = (window: any[], older?: TaskHistory) => {
    clearJsonlEntries(TAB)
    segmentIndexByTab.value = older ? new Map([[TAB, { boundaries: [], counts: [], lists: older }]]) : new Map()
    jsonlEntriesByTab.value = new Map([[TAB, window]])
    return { todos: activeTodos.value, plan: activePlan.value }
  }
  for (let seed = 0; seed < 150; seed++) {
    const transcript = randomTranscript(seed)
    const before = shown(transcript)
    const lists = fold(transcript)
    const older = lists.snapshot()!
    for (const kept of [0, 1, 5, 20, 60, transcript.length])
      expect(shown(kept ? transcript.slice(-kept) : [], older), `seed ${seed}, ${kept} rows`).toEqual(before)
    // The same lists from what the server saves about a long transcript.
    const { calls, spans, end: last } = lists.checkpoint()
    const restored = new TaskHistoryIndex()
    for (const [start, end] of spans) restored.add(transcript.find((entry) => entry._pos === start), [start, end], new Set(calls))
    restored.restored(last)
    const saved = restored.snapshot()!
    expect(saved, `seed ${seed}`).toEqual(older)
    for (const kept of [0, 20, transcript.length])
      expect(shown(kept ? transcript.slice(-kept) : [], saved), `seed ${seed}, restored, ${kept} rows`).toEqual(before)
  }
})
