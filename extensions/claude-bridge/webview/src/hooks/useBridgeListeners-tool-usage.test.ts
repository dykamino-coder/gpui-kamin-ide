import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '../../shared/types'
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
  resetToolUsage('fixture')
})

it.each(['chat', 'console', 'plan', 'todos', 'agents', 'toolsUsage'] as const)(
  '%s retains tool IDs only for the usage panel',
  panel => {
    let receive: Parameters<KaminBridgeApi['onJsonlEntries']>[0] | undefined
    const bridge = new Proxy({}, {
      get: (_, name: string) => {
        if (name === 'onJsonlEntries') return (listener: typeof receive) => { receive = listener; return () => {} }
        if (name.startsWith('on')) return () => () => {}
        return () => Promise.resolve(name === 'listTabs' ? [] : null)
      },
    }) as KaminBridgeApi
    useBridgeListeners(bridge, { current: new Map() }, { value: false }, panel)
    expect(receive).toBeDefined()
    const rows = [{ type: 'assistant', uuid: 'entry', message: {
      role: 'assistant', content: [{ type: 'tool_use', name: 'Read', id: 'tool-1', input: {} }],
    } }]
    receive!('fixture', rows)
    receive!('fixture', rows)
    expect(toolUsageSeenCount('fixture')).toBe(panel === 'toolsUsage' ? 1 : 0)
    expect(toolUsageForTab('fixture').map(tool => tool.count)).toEqual(panel === 'toolsUsage' ? [1] : [])
  },
)
