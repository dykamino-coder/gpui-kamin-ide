import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { markOpen, getOpenTimeline, lastEngineSwitch } from '../signals/open-timeline'
import { useBridgeListeners } from './useBridgeListeners'
import { scheduleSaveTabsState } from '../lib/tabs-persist'
import { getJsonlGeneration, jsonlEntriesByTab, tabNeedsRefill } from '../signals/jsonl'
import { snapshot } from '../lib/command-state'
import { activeTabId, tabs } from '../signals/tabs'
import { pickedEffortByTab } from '../signals/ui'
import { boundTabId } from '../signals/session-binding'
import { failTabLoad, STALLED_REASON, tabLoadFailures } from '../signals/tab-load'
import { tabAgentTrees, tabJsonlLive } from '../signals/agents'
import { mcpLoading, tabPromptReady, lastSendAt } from '../signals/connection'
import { tabActivity, tabHibernation, tabWaiting } from '../signals/ui'
import { segmentIndexByTab } from '../signals/all-segments'
import { activeSegmentTsByTab } from '../signals/compact-segments'
import { usageByTab } from '../signals/session-usage'
import { enqueueLocal, localQueue, consumedRowCount, reconcileQueueWithEntries } from '../signals/queue'
import { tabScrollMemory } from '../signals/scroll-memory'
import { keptRefusals, noteKept } from '../signals/kept-refusals'
import { agentReplays } from '../signals/agent-replay'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'

it('a pending completion cannot report a cleared engine history as ready', async () => {
  vi.useFakeTimers()
  const emit = listen()
  const id = 'switch-replay'
  const previous = [activeTabId.value, boundTabId.value] as const
  const loading = mcpLoading.value
  try {
    emit('onTabCreated', tab(id))
    activeTabId.value = boundTabId.value = id
    mcpLoading.value = false
    tabPromptReady.value = new Map([[id, true]])
    expect(snapshot().settling).toBe(false)
    const status = (data: object) => emit('onJsonlStatus', id, { status: 'watching', ...data })
    status({ replayComplete: true })
    status({ compacted: true })
    await Promise.resolve()
    expect(snapshot().settling).toBe(true)
    expect(tabJsonlLive.value.has(id)).toBe(false)
    emit('onJsonlEntries', id, [{ type: 'system', uuid: 'meta' }])
    expect(snapshot().settling).toBe(true)
    status({ replayComplete: true })
    await Promise.resolve()
    expect(snapshot().settling).toBe(false)
  } finally {
    emit('onTabClosed', id)
    activeTabId.value = previous[0]
    boundTabId.value = previous[1]
    mcpLoading.value = loading
  }
})

// What the webview keeps for a tab ends with the tab, and an open replay ends
// with the connection that was sending it.

afterEach(() => { vi.useRealTimers(); for (const cleanup of effects.splice(0)) cleanup() })

function listen(timers = new Map<string, ReturnType<typeof setTimeout>>(), panel: Parameters<typeof useBridgeListeners>[3] = 'chat') {
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, [...listeners.get(name) ?? [], callback]); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: timers }, { value: false }, panel)
  return (name: string, ...args: unknown[]) => listeners.get(name)!.forEach(fn => fn(...args))
}
const tab = (id: string): TabInfo => ({ id, label: id, cwd: '/p', folderName: 'p', createdAt: '2026-12-09', status: 'connected' } as TabInfo)

it.each(['agents', 'plan', 'todos', 'console', 'toolsUsage', 'customize', 'chat'] as const)(
  '%s follows the live list but only the chat saves the pins', panel => {
    vi.mocked(scheduleSaveTabsState).mockClear()
    const emit = listen(undefined, panel)
    const id = 'pin-owner-' + panel
    emit('onTabCreated', tab(id))
    expect(tabs.peek().some(t => t.id === id)).toBe(true)
    emit('onTabClosed', id)
    expect(tabs.peek().some(t => t.id === id)).toBe(false)
    expect(scheduleSaveTabsState).toHaveBeenCalledTimes(panel === 'chat' ? 2 : 0)
  },
)

it('clears model and effort on engine change and drops tab-local picks on close', () => {
  const emit = listen()
  const id = 'level-owner'
  emit('onTabCreated', { ...tab(id), engine: 'claude', model: 'opus', effort: 'max' })
  pickedEffortByTab.value = new Map([[id, 'max']])
  emit('onSessionRestarted', id, { engine: 'codex' })
  expect(tabs.peek().find(t => t.id === id)).toMatchObject({ engine: 'codex', model: undefined, effort: undefined })
  expect(pickedEffortByTab.peek().has(id)).toBe(false)
  pickedEffortByTab.value = new Map([[id, 'medium']])
  emit('onTabClosed', id)
  expect(pickedEffortByTab.peek().has(id)).toBe(false)
})

it('an engine that starts again for a sleeping chat is no work of the agent', () => {
  const emit = listen()
  emit('onTabCreated', tab('waking'))
  emit('onSessionActivity', 'waking', { hookDriven: true, isWorking: true, waiting: false, rawTitle: 'Waking up the session…', hibernation: 'waking' })
  expect(tabHibernation.peek().get('waking')).toBe('waking')
  expect(tabActivity.peek().get('waking')?.isWorking).toBe(false)
  expect(tabPromptReady.peek().get('waking')).toBe(true)
  emit('onSessionActivity', 'waking', { hookDriven: true, isWorking: true })
  expect(tabActivity.peek().get('waking')?.isWorking).toBe(true)
  emit('onTabClosed', 'waking')
})
it('ignores an old MCP status when the host reconnects or emits a newer state', async () => {
  const previous = mcpLoading.value
  try {
    const emit = listen()
    emit('onMcpLoading')
    await Promise.resolve()
    expect(mcpLoading.value).toBe(true)
    emit('onMcpReady')
    expect(mcpLoading.value).toBe(false)
    listen()
    effects.pop()!()
    mcpLoading.value = true
    await Promise.resolve()
    expect(mcpLoading.value).toBe(true)
  } finally {
    mcpLoading.value = previous
  }
})

it('a closed tab leaves no paging generation, refill mark or scroll position behind', () => {
  const emit = listen()
  emit('onTabCreated', tab('gone'))
  emit('onJsonlEntries', 'gone', [{ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }])
  tabScrollMemory.set('gone', { scrollTop: 10, atBottom: false })
  emit('onTabClosed', 'gone')
  expect(tabNeedsRefill('gone')).toBe(false)
  expect(getJsonlGeneration('gone')).toBe(0)
  expect(tabScrollMemory.has('gone')).toBe(false)
})

it('a closed tab takes its kept refusals with it and leaves those of the others', () => {
  const emit = listen()
  for (const id of ['gone', 'other']) {
    emit('onTabCreated', tab(id))
    noteKept(id, { id: 'm1', bytes: 10, warning: 'too large' })
  }
  emit('onTabClosed', 'gone')
  expect([...keptRefusals.peek().keys()]).toEqual(['other'])
  emit('onTabClosed', 'other')
  expect(keptRefusals.peek().size).toBe(0)
})

it.each(['close', 'snapshot'])('releases only the removed tab on %s, including host-owned queue entries', mode => {
  const emit = listen()
  for (const id of ['gone', 'kept']) {
    emit('onTabCreated', tab(id))
    enqueueLocal(id, 'a saved message with an attachment', { hostOwned: true })
    enqueueLocal(id, 'still waiting for another delivery')
    enqueueLocal(id, 'already accepted message')
    emit('onJsonlEntries', id, [{ type: 'user', uuid: 'accepted', _ord: 2, message: { role: 'user', content: 'already accepted message' } }])
    reconcileQueueWithEntries(id)
    emit('onSessionActivity', id, { isWorking: true, waiting: true, hookDriven: true, promptReady: false, hibernation: 'asleep' })
    emit('onSessionUsage', id, { engine: 'codex' })
    emit('onBoundaries', id, { boundaries: [], counts: [1] })
    activeSegmentTsByTab.value.set(id, 'previous')
    lastSendAt.value.set(id, Date.now())
    failTabLoad(id, STALLED_REASON)
    markOpen(id, 'mounted')
    emit('onSessionRestarted', id, { engineSwitch: { prepareMs: 3, startMs: 40 } })
  }
  const stores = { tabLoadFailures, localQueue, tabActivity, tabWaiting, tabPromptReady, lastSendAt,
    tabHibernation, usageByTab, segmentIndexByTab, activeSegmentTsByTab }
  const retained = (id: string) => Object.keys(stores).filter(key => stores[key as keyof typeof stores].peek().has(id))
  expect(consumedRowCount('gone')).toBe(1)
  expect(retained('gone')).toEqual(Object.keys(stores))
  if (mode === 'snapshot') emit('onTabListChanged', [tab('kept')])
  else emit('onTabClosed', 'gone')
  expect(retained('gone')).toEqual([])
  expect(getOpenTimeline('gone')).toEqual([])
  expect(getOpenTimeline('kept')).toHaveLength(1)
  expect(lastEngineSwitch('gone')).toBeUndefined()
  expect(lastEngineSwitch('kept')).toEqual({ prepareMs: 3, startMs: 40 })
  expect(consumedRowCount('gone')).toBe(0)
  expect(retained('kept')).toEqual(Object.keys(stores))
  expect(consumedRowCount('kept')).toBe(1)
  emit('onTabClosed', 'kept')
})

it.each(['close', 'disconnect', 'reconnection', 'hook', 'restart', 'dispose'])('cancels a pending terminal prompt on %s', mode => {
  vi.useFakeTimers()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const emit = listen(timers)
  const id = 'pending-' + mode
  emit('onTabCreated', tab(id))
  emit('onOutput', id, '❯')
  expect(timers.has(id)).toBe(true)
  if (mode === 'close') emit('onTabClosed', id)
  if (mode === 'disconnect') emit('onConnectionStateChange', id, { status: 'disconnected' })
  if (mode === 'reconnection') emit('onConnectionStateChange', id, { status: 'connecting', nextRetryAt: Date.now() + 1000 })
  if (mode === 'hook') emit('onSessionActivity', id, { hookDriven: true, promptReady: false })
  if (mode === 'restart') emit('onSessionRestarted', id, { engine: 'codex' })
  if (mode === 'dispose') for (const cleanup of effects.splice(0)) cleanup()
  expect(timers.has(id)).toBe(false)
  const ready = tabPromptReady.peek().get(id)
  vi.advanceTimersByTime(600)
  expect(tabPromptReady.peek().get(id)).toBe(ready)
  emit('onTabClosed', id)
})

it('drops late history, streaming and activity for closed tabs, then accepts deliberate reuse', async () => {
  vi.useFakeTimers()
  const emit = listen()
  const id = 'late-history'
  emit('onTabCreated', tab(id))
  emit('onTabClosed', id)
  const row = { type: 'user', uuid: 'old', message: { role: 'user', content: 'past' } }
  emit('onJsonlStatus', id, { status: 'watching', replayComplete: false })
  emit('onJsonlEntries', id, [row])
  emit('onStreamingEntry', id, { type: 'assistant', uuid: 'partial', message: { id: 'm', content: [] } })
  emit('onBoundaries', id, { boundaries: [], counts: [1] })
  emit('onSessionUsage', id, { engine: 'codex' })
  emit('onSessionActivity', id, { isWorking: true, hookDriven: true })
  emit('onSessionRestarted', id, { engineSwitch: { prepareMs: 3, startMs: 40 } })
  emit('onJsonlStatus', id, { replayComplete: true })
  expect(agentReplays.open(id)).toBe(false)
  await Promise.resolve()
  expect(jsonlEntriesByTab.peek().has(id)).toBe(false)
  expect(tabJsonlLive.peek().has(id)).toBe(false)
  expect(segmentIndexByTab.peek().has(id)).toBe(false)
  expect(usageByTab.peek().has(id)).toBe(false)
  expect(tabActivity.peek().has(id)).toBe(false)
  expect(lastEngineSwitch(id)).toBeUndefined()
  emit('onTabCreated', tab(id))
  emit('onJsonlEntries', id, [{ ...row, uuid: 'new' }])
  expect(jsonlEntriesByTab.peek().get(id)?.map(entry => entry.uuid)).toEqual(['new'])
  emit('onTabClosed', id)
})

it('an unknown tab cannot publish a staged agent tree or report live history', async () => {
  vi.useFakeTimers()
  const emit = listen()
  const id = 'no-host'
  emit('onTabCreated', tab(id))
  emit('onJsonlStatus', id, { status: 'watching', replayComplete: false })
  emit('onJsonlStatus', id, { replayComplete: true, unknownTab: true })
  await Promise.resolve()
  expect(agentReplays.open(id)).toBe(false)
  expect(tabJsonlLive.peek().has(id)).toBe(false)
  expect(tabAgentTrees.peek().has(id)).toBe(false)
  emit('onJsonlStatus', id, { replayComplete: true })
  await Promise.resolve()
  expect(tabJsonlLive.peek().has(id)).toBe(true)
  emit('onJsonlStatus', id, { replayComplete: true, unknownTab: true })
  expect(tabJsonlLive.peek().has(id)).toBe(false)
  emit('onTabClosed', id)
})

it('does not reactivate a closed tab on a delayed switch', () => {
  const emit = listen()
  const id = 'closed-switch'
  emit('onTabCreated', tab(id))
  emit('onTabClosed', id)
  const selected = activeTabId.peek()
  emit('onTabSwitched', id, 1, 42)
  expect(activeTabId.peek()).toBe(selected)
})

it.each([{ status: 'disconnected' }, { status: 'connecting', nextRetryAt: 1 }])('a lost connection cancels the delayed completion before the next agent replay (%o)', async lost => {
  vi.useFakeTimers()
  const emit = listen()
  const id = 'interrupted-replay'
  emit('onTabCreated', tab(id))
  emit('onJsonlStatus', id, { replayComplete: true })
  emit('onConnectionStateChange', id, lost)
  await Promise.resolve()
  expect(tabJsonlLive.peek().has(id)).toBe(false)
  emit('onJsonlStatus', id, { status: 'watching', replayComplete: false })
  emit('onJsonlStatus', id, { replayComplete: true })
  await Promise.resolve()
  expect(tabJsonlLive.peek().has(id)).toBe(true)
  emit('onTabClosed', id)
})

it('a replay whose connection drops is ended; the published tree stays', () => {
  const emit = listen()
  emit('onTabCreated', tab('dropped'))
  emit('onJsonlStatus', 'dropped', { status: 'watching', replayComplete: false })
  expect(agentReplays.open('dropped')).toBe(true)
  emit('onConnectionStateChange', 'dropped', { status: 'disconnected' })
  expect(agentReplays.open('dropped')).toBe(false)
})

it.each([
  ['disconnect', 'claude'], ['disconnect', 'antigravity'], ['disconnect', 'codex'],
  ['exit', 'codex'], ['scheduled retry', 'codex'], ['snapshot', 'codex'], ['plain', 'codex'],
])(
  'continues the same block after %s on %s without dropping the first delta', (scenario, engine) => {
    const emit = listen()
    const id = 'cut-' + scenario + engine
    emit('onTabCreated', { ...tab(id), engine })
    const stub = {
      type: 'assistant', uuid: 'live', __streaming: true, __streamingActiveBlock: 0,
      message: { role: 'assistant', id: 'a', content: [{ type: 'text', text: 'A' }] },
    }
    const first = () => jsonlEntriesByTab.peek().get(id)?.[0]
    const delta = (offset: number) =>
      emit('onStreamingDelta', id, { msgId: 'a', blockIdx: 0, offset, appendText: 'B', kind: 'text' })
    emit('onStreamingEntry', id, stub)
    expect(first()?.__streaming).toBe(true)
    if (scenario !== 'plain') {
      if (scenario === 'exit') emit('onExit', id, 0)
      else emit('onConnectionStateChange', id, scenario === 'scheduled retry'
        ? { status: 'connecting', nextRetryAt: 1 } : { status: 'disconnected' })
      expect(first()?.message).toEqual(stub.message)
      expect(first()?.__streaming).toBe(false)
      expect(first()?.__streamingActiveBlock).toBeUndefined()
      emit('onConnectionStateChange', id, { status: 'connected' })
      delta(0)
      expect(first()?.__streaming).toBe(false)
      if (scenario === 'snapshot') emit('onStreamingEntry', id, stub)
    }
    delta(1)
    expect(first()).toMatchObject({
      __streaming: true, __streamingActiveBlock: 0, message: { content: [{ text: 'AB' }] },
    })
    emit('onTabClosed', id)
  },
)
