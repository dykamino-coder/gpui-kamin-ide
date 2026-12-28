import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { forgetJsonlTab, jsonlEntriesByTab } from '../signals/jsonl'
import { resetToolUsage, toolUsageForTab, toolUsageSeenCount } from '../signals/tool-usage'
import { useBridgeListeners } from './useBridgeListeners'
import { tabs } from '../signals/tabs'
import { resetConnectionReconciliation } from '../signals/tab-connection-reconcile'

const cleanups = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (setup: () => () => void) => cleanups.push(setup()),
}))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))

afterEach(() => {
  cleanups.splice(0).forEach(dispose => dispose())
  forgetJsonlTab('fixture')
  resetToolUsage('fixture')
  tabs.value = []
  resetConnectionReconciliation()
})

it.each(['chat', 'console', 'plan', 'todos', 'agents', 'toolsUsage'] as const)(
  '%s retains only the task rows and usage counts it consumes',
  panel => {
    let receive: Parameters<KaminBridgeApi['onJsonlEntries']>[0] | undefined
    const subscriptions = new Set<string>()
    const bridge = new Proxy({}, {
      get: (_, name: string) => {
        subscriptions.add(name)
        if (name === 'onJsonlEntries') return (listener: typeof receive) => { receive = listener; return () => {} }
        if (name.startsWith('on')) return () => () => {}
        return () => Promise.resolve(name === 'listTabs' ? [] : null)
      },
    }) as KaminBridgeApi
    useBridgeListeners(bridge, { current: new Map() }, { value: false }, panel)
    expect(subscriptions.has('onBoundaries')).toBe(panel !== 'console')
    expect(subscriptions.has('onSegmentPage')).toBe(panel === 'chat')
    expect(!!receive).toBe(panel !== 'console')
    const rows = [{ type: 'assistant', uuid: 'entry', message: {
      role: 'assistant', content: [{ type: 'tool_use', name: 'TaskCreate', id: 'tool-1', input: {} }],
    } }]
    receive?.('fixture', rows)
    receive?.('fixture', rows)
    const storesTasks = panel !== 'console' && panel !== 'toolsUsage'
    expect(jsonlEntriesByTab.peek().get('fixture')?.length ?? 0).toBe(storesTasks ? 1 : 0)
    expect(toolUsageSeenCount('fixture')).toBe(panel === 'toolsUsage' ? 1 : 0)
    expect(toolUsageForTab('fixture').map(tool => tool.count)).toEqual(panel === 'toolsUsage' ? [1] : [])
  },
)

it('a closed tab takes its counts with it', () => {
  const listeners = new Map<string, (...args: any[]) => void>()
  const bridge = new Proxy({}, {
    get: (_, name: string) => name.startsWith('on')
      ? (listener: (...args: any[]) => void) => { listeners.set(name, listener); return () => {} }
      : () => Promise.resolve(name === 'listTabs' ? [] : null),
  }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'toolsUsage')
  listeners.get('onJsonlEntries')!('fixture', [{ type: 'assistant', uuid: 'entry', message: {
    role: 'assistant', content: [{ type: 'tool_use', name: 'Read', id: 'tool-1', input: {} }],
  } }])
  expect(toolUsageSeenCount('fixture')).toBe(1)
  listeners.get('onTabClosed')!('fixture')
  expect(toolUsageSeenCount('fixture')).toBe(0)
})

function toolsPage(count: number) {
  const listeners = new Map<string, (...args: any[]) => void>()
  const usage = [{ name: 'Read', count, failed: 1, lastTs: '2026-12-27T12:00:00Z' }]
  const index = { boundaries: [{ ts: 'boundary' }], counts: [37, 311], toolUsage: usage }
  const emit = (name: string, ...args: unknown[]) => listeners.get(name)?.(...args)
  const request = vi.fn((id: string) => emit('onBoundaries', id, index))
  const bridge = new Proxy({}, {
    get: (_, name: string) => name === 'requestBoundaries' ? request : name.startsWith('on')
      ? (listener: (...args: any[]) => void) => { listeners.set(name, listener); return () => {} }
      : () => Promise.resolve(null),
  }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'toolsUsage')
  return { emit, usage, index, request }
}

it('restores a paged conversation from the index with no replay rows', async () => {
  const { emit, usage, index } = toolsPage(4)
  emit('onJsonlStatus', 'fixture', { status: 'watching', replayComplete: false })
  emit('onJsonlStatus', 'fixture', { status: 'watching', replayComplete: true })
  await Promise.resolve()
  emit('onBoundaries', 'fixture', index)
  expect(toolUsageForTab('fixture')).toEqual(usage)
})

it('recovers a tab dropped and reintroduced by list snapshots without another status', () => {
  const { emit, usage, request } = toolsPage(7)
  const tab = { id: 'fixture', status: 'connected' }
  emit('onTabListChanged', [tab], 1)
  emit('onJsonlEntries', tab.id, Array.from({ length: 63 }, (_, i) => i < 7
    ? { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: String(i) }] } }
    : { type: 'user', message: { content: 'hello' } }))
  expect(toolUsageForTab(tab.id)[0]?.count).toBe(7)
  expect(toolUsageSeenCount(tab.id)).toBe(7)
  emit('onTabListChanged', [], 2)
  expect(toolUsageForTab(tab.id)).toEqual([])
  request.mockClear()
  emit('onTabListChanged', [tab], 3)
  expect(toolUsageForTab(tab.id)).toEqual(usage)
  expect(request).toHaveBeenCalledWith(tab.id)
})

it('uses a legacy window until a full index arrives and ignores overlapping rows thereafter', () => {
  const { emit, index, usage } = toolsPage(4)
  const row = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: 'one' }] } }
  emit('onJsonlEntries', 'fixture', [row])
  emit('onBoundaries', 'fixture', { boundaries: [], counts: [311] })
  emit('onJsonlEntries', 'fixture', [row])
  expect(toolUsageForTab('fixture')[0]?.count).toBe(1)
  emit('onBoundaries', 'fixture', index)
  emit('onJsonlEntries', 'fixture', [row])
  emit('onBoundaries', 'fixture', { boundaries: [], counts: [] })
  expect(toolUsageForTab('fixture')).toEqual(usage)
  expect(toolUsageSeenCount('fixture')).toBe(0)
  emit('onBoundaries', 'fixture', { ...index, toolUsage: [{ ...usage[0], count: 5 }] })
  expect(toolUsageForTab('fixture')[0]?.count).toBe(5)
})
