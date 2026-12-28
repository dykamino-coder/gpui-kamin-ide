import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
// A real save is a 200 ms debounce that reads `window` (none here) and would fire after the test.
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
import { useBridgeListeners } from './useBridgeListeners'
import { tabs } from '../signals/tabs'
import { isClosedTab, resetConnectionReconciliation } from '../signals/tab-connection-reconcile'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { submissions } from '../signals/submissions'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'

// The page holds the host's whole tab list from its start (a reload, a
// reconnect) on, not only what change events it happened to hear: KaminIDE
// 1.0.167 started with 3 tabs on the host and 1 in the chat page, and the chat
// shown, bound to a tab the page did not know, had no title, no connection
// state and refused commands until another tab's change event came.

const tab = (id: string): TabInfo => ({ id, label: id, cwd: '/p', folderName: 'p', createdAt: '2026-12-09', status: 'disconnected' } as TabInfo)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => { tabs.value = []; resetConnectionReconciliation() })
afterEach(() => { for (const cleanup of effects.splice(0)) cleanup() })

function listen(host: { revision: number; tabs: TabInfo[] }, snapshots = true) {
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const asked = { snapshot: 0 }
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => {
      listeners.set(name, [...listeners.get(name) ?? [], callback])
      return () => {}
    }
    if (name === 'listTabSnapshot') return snapshots
      ? () => { asked.snapshot++; return Promise.resolve({ revision: host.revision, tabs: [...host.tabs] }) }
      : undefined
    if (name === 'listTabs') return () => Promise.resolve([...host.tabs])
    return () => Promise.resolve(null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  return { emit: (name: string, ...args: unknown[]) => { for (const listener of listeners.get(name)!) listener(...args) }, asked }
}
const ids = () => tabs.value.map((t) => t.id).sort()

it('restores event delivery when a closed tab returns through the authoritative list', async () => {
  const { emit } = listen({ revision: 1, tabs: [tab('returned')] })
  await settle()
  emit('onTabClosed', 'returned')
  expect(isClosedTab('returned')).toBe(true)
  emit('onTabListChanged', [tab('returned')], 2)
  expect(ids()).toEqual(['returned'])
  expect(isClosedTab('returned')).toBe(false)
  const entry = { type: 'assistant', uuid: 'returned-output', message: { content: [] } }
  emit('onJsonlEntries', 'returned', [entry])
  expect(jsonlEntriesByTab.value.get('returned')).toContainEqual(entry)
  emit('onSubmission', 'returned', { id: 'returned-receipt', state: 'queued', text: 'queued message' })
  expect(submissions.value.get('returned')).toContainEqual(expect.objectContaining({ id: 'returned-receipt' }))
})

it('takes the whole tab list from the host when it starts, whatever events it missed', async () => {
  listen({ revision: 3, tabs: [tab('a'), tab('b'), tab('c')] })
  await settle()
  expect(ids()).toEqual(['a', 'b', 'c'])
})

it('takes the list of a restarted host, which numbers from the start, and no late list of the old one', async () => {
  const { emit } = listen({ revision: 0, tabs: [] })
  await settle()
  emit('onTabListChanged', [tab('a')], 40, 100)
  emit('onTabListChanged', [tab('a'), tab('new')], 1, 200)
  expect(ids()).toEqual(['a', 'new'])
  emit('onTabListChanged', [tab('a')], 41, 100)
  expect(ids()).toEqual(['a', 'new'])
})

it('a host without the versioned snapshot still gives its list', async () => {
  listen({ revision: 0, tabs: [tab('a'), tab('b')] }, false)
  await settle()
  expect(ids()).toEqual(['a', 'b'])
})

it('a tab shown that the page does not know brings the list', async () => {
  const host = { revision: 1, tabs: [tab('a')] }
  const { emit, asked } = listen(host)
  await settle()
  host.tabs.push(tab('shown'))
  host.revision = 2
  emit('onTabSwitched', 'shown', 5, 1)
  await settle()
  expect(ids()).toEqual(['a', 'shown'])
  // A switch to a tab it knows asks nothing.
  const before = asked.snapshot
  emit('onTabSwitched', 'a', 6, 1)
  await settle()
  expect(asked.snapshot).toBe(before)
})

it('a change older than the list the page holds does not roll it back', async () => {
  const { emit } = listen({ revision: 4, tabs: [tab('a'), tab('b')] })
  await settle()
  emit('onTabListChanged', [tab('a')], 3)
  expect(ids()).toEqual(['a', 'b'])
  emit('onTabListChanged', [tab('a'), tab('b'), tab('c')], 5)
  expect(ids()).toEqual(['a', 'b', 'c'])
})
