import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
// A real save is a 200 ms debounce that reads `window` (none here) and would fire after the test.
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
import { resetConnectionReconciliation } from '../signals/tab-connection-reconcile'
import { useBridgeListeners } from './useBridgeListeners'
import { activeTabId, tabs } from '../signals/tabs'
import { boundTabId } from '../signals/session-binding'
import { mcpLoading, tabPromptReady } from '../signals/connection'
import { snapshot } from '../lib/command-state'
import { tabJsonlLive, tabAgentTrees, tabAgentHistory } from '../signals/agents'
import { findAgentByName } from '@kamin/bridge-client/chat-view'
import { agentReplays } from '../signals/agent-replay'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const boundaries = vi.fn()
let listeners: Map<string, (...args: any[]) => void>
beforeEach(() => {
  resetConnectionReconciliation()
  boundaries.mockClear()
  listeners = new Map()
  vi.useFakeTimers()
  tabAgentTrees.value = new Map()
  tabJsonlLive.value = new Set()
  tabAgentHistory.value = new Map()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name === 'requestBoundaries') return boundaries
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
})
afterEach(() => { for (const cleanup of effects.splice(0)) cleanup(); vi.clearAllTimers(); vi.useRealTimers() })

const agent = (name: string): any => ({ type: 'assistant', uuid: name, message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${name}`, name: 'Agent', input: { name, team_name: 'test', subagent_type: 'general-purpose', prompt: 'test' } }] } })
const status = (complete: boolean) => listeners.get('onJsonlStatus')!('a', { status: 'watching', replayComplete: complete })
describe('INC-2026-0009 actual status listener completion', () => {
  it('archives a completed live child without waiting for a server tree event', () => {
    activeTabId.value = 'a'
    listeners.get('onJsonlEntries')!('a', [agent('worker'), {
      type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_worker', is_error: true }] },
    }])
    vi.advanceTimersByTime(5100)
    expect(tabAgentHistory.value.get('a')?.map(child => child.status)).toEqual(['error'])
    expect(tabAgentTrees.value.get('a')!.teams.size).toBe(0)
  })

  it('keeps commands pending through an unmetered replay until its rows publish', async ({ onTestFinished }) => {
    const previous = [activeTabId.value, boundTabId.value, tabPromptReady.value, mcpLoading.value, tabs.value] as const
    onTestFinished(() => {
      ;[activeTabId.value, boundTabId.value, tabPromptReady.value, mcpLoading.value, tabs.value] = previous
    })
    activeTabId.value = boundTabId.value = 'a'
    tabs.value = [{ id: 'a', status: 'connected' }] as typeof tabs.value
    tabPromptReady.value = new Map([['a', true]])
    mcpLoading.value = false
    status(false)
    listeners.get('onJsonlEntries')!('a', [agent('partial')])
    expect(snapshot().replayPct).toBeNull()
    expect(snapshot().busy).toBe(true)
    status(true)
    expect(snapshot().busy).toBe(true)
    await Promise.resolve()
    expect(snapshot().busy).toBe(false)
  })
  it('publishes a flushed replay at the next microtask even without a timer tick', async () => {
    status(false)
    listeners.get('onJsonlEntries')!('a', [agent('ready')])
    status(true)
    expect(tabJsonlLive.value.has('a')).toBe(false)
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(true)
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'ready')).toBeDefined()
  })
  it('treats a row immediately following the completion marker as live', async () => {
    status(false)
    listeners.get('onJsonlEntries')!('a', [agent('old')])
    status(true)
    listeners.get('onJsonlEntries')!('a', [agent('live')])
    expect(agentReplays.staged('a')).toBe(0)
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'live')?.status).toBe('running')
    await Promise.resolve()
    expect(boundaries).toHaveBeenCalledOnce()
  })
  it('rejects G1 completion before changing G2 live/staging state', async () => {
    status(false)
    status(true)
    status(false)
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(false)
    expect(boundaries).not.toHaveBeenCalled()
    listeners.get('onJsonlEntries')!('a', [agent('new')])
    status(true)
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(true)
    expect(agentReplays.staged('a')).toBe(0)
    expect(tabAgentTrees.value.has('a')).toBe(true)
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'new')).toBeDefined()
    expect(boundaries).toHaveBeenCalledTimes(1)
    listeners.get('onJsonlEntries')!('a', [agent('live')])
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'live')?.status).toBe('running')
    expect(agentReplays.staged('a')).toBe(0)
  })
  it('publishes the newest generation when both completions are queued', async () => {
    status(false); status(true); status(false); status(true)
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(true)
    expect(tabAgentTrees.value.has('a')).toBe(true)
    expect(agentReplays.staged('a')).toBe(0)
  })
  it('cannot resurrect a closed tab or mutate after listener cleanup', async () => {
    status(false); status(true)
    listeners.get('onTabClosed')!('a')
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(false)
    status(false); status(true)
    for (const cleanup of effects.splice(0)) cleanup()
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(false)
    expect(agentReplays.staged('a')).toBe(0)
  })
})


describe('INC-0067 metadata must not start another agent replay', () => {
  const entries = (tab: string, rows: any[]): void => listeners.get('onJsonlEntries')!(tab, rows)
  const meta = (data: any): void => listeners.get('onJsonlStatus')!('a', { status: 'watching', ...data })
  const idle = (name: string): any => ({ type: 'user', uuid: `idle-${name}`, message: { role: 'user', content: `<teammate-message teammate_id="${name}">${JSON.stringify({ type: 'idle_notification', idleReason: 'available' })}</teammate-message>` } })
  const hydrate = async (): Promise<void> => {
    status(false)
    entries('a', ['one', 'two', 'three', 'four', 'five'].map(agent))
    status(true)
    await Promise.resolve()
  }
  it('applies four idle events live after a compact-index status', async () => {
    await hydrate()
    meta({}) // the host sends boundaries separately; this status has no completion flag
    entries('a', ['one', 'two', 'three', 'four'].map(idle))
    expect(tabJsonlLive.value.has('a')).toBe(true)
    expect(agentReplays.open('a')).toBe(false)
    const workers = tabAgentTrees.value.get('a')!.teams.get('test')!.agents
    expect([...workers.values()].filter(a => a.status === 'running').map(a => a.name)).toEqual(['five'])
  })
  it('keeps staged rows and the pending completion through progress-only updates', async () => {
    status(false)
    entries('a', [agent('first')])
    meta({ replayProgress: { sent: 1, total: 2 } })
    entries('a', [agent('second')])
    status(true)
    meta({ replayProgress: { sent: 2, total: 2 } })
    await Promise.resolve()
    expect(tabJsonlLive.value.has('a')).toBe(true)
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'first')).toBeDefined()
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'second')).toBeDefined()
    expect(agentReplays.staged('a')).toBe(0)
  })
  it('preserves another parent while the same-name child completes in this tab', async () => {
    await hydrate()
    listeners.get('onJsonlStatus')!('b', { status: 'watching', replayComplete: false })
    entries('b', [agent('one')])
    listeners.get('onJsonlStatus')!('b', { status: 'watching', replayComplete: true })
    await Promise.resolve()
    meta({})
    entries('a', [idle('one')])
    expect(findAgentByName(tabAgentTrees.value.get('a'), 'one')?.status).toBe('done')
    expect(findAgentByName(tabAgentTrees.value.get('b'), 'one')?.status).toBe('running')
    expect(tabJsonlLive.value.has('b')).toBe(true)
  })
})
