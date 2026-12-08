import { afterEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { useBridgeListeners } from './useBridgeListeners'
import { getJsonlGeneration, tabNeedsRefill } from '../signals/jsonl'
import { tabScrollMemory } from '../signals/scroll-memory'
import { isAgentReplayStaging } from '../signals/agent-replay'
import type { KaminBridgeApi, TabInfo } from '../../shared/types'

// What the webview keeps for a tab ends with the tab, and an open replay ends
// with the connection that was sending it.

afterEach(() => { for (const cleanup of effects.splice(0)) cleanup() })

function listen() {
  const listeners = new Map<string, (...args: any[]) => void>()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat', true)
  return (name: string, ...args: unknown[]) => listeners.get(name)!(...args)
}
const tab = (id: string): TabInfo => ({ id, label: id, cwd: '/p', folderName: 'p', createdAt: '2026-12-09', status: 'connected' } as TabInfo)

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

it('a replay whose connection drops is ended; the published tree stays', () => {
  const emit = listen()
  emit('onTabCreated', tab('dropped'))
  emit('onJsonlStatus', 'dropped', { status: 'watching', replayComplete: false })
  expect(isAgentReplayStaging('dropped')).toBe(true)
  emit('onConnectionStateChange', 'dropped', { status: 'disconnected' })
  expect(isAgentReplayStaging('dropped')).toBe(false)
})
