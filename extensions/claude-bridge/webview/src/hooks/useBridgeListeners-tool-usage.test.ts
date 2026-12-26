import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { forgetJsonlTab, jsonlEntriesByTab } from '../signals/jsonl'
import { resetToolUsage, toolUsageForTab, toolUsageSeenCount } from '../signals/tool-usage'
import { useBridgeListeners } from './useBridgeListeners'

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
    expect(subscriptions.has('onBoundaries')).toBe(panel !== 'console' && panel !== 'toolsUsage')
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
