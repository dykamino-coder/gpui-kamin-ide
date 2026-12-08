import { afterEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { useBridgeListeners } from './useBridgeListeners'
import { activeTabId, tabs } from '../signals/tabs'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { activeWidgets, showQuestion } from '../signals/widgets'
import type { KaminBridgeApi, TabInfo } from '../../shared/types'

// The active tab and every tab's state follow the host, whichever event says it:
// a sequenced switch, an unsequenced one, a close, or a tab-list snapshot.

afterEach(() => { for (const cleanup of effects.splice(0)) cleanup() })

function listen() {
  // An event may have several subscribers; every one of them hears it.
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, [...(listeners.get(name) ?? []), callback]); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat', true)
  return (name: string, ...args: unknown[]) => { for (const heard of listeners.get(name)!) heard(...args) }
}
const tab = (id: string): TabInfo => ({ id, label: id, cwd: '/project', folderName: 'project', createdAt: '2026-12-09', status: 'connected' } as TabInfo)

it('a switch without a sequence does not block every later sequenced switch', () => {
  const emit = listen()
  emit('onTabSwitched', 'first')
  expect(activeTabId.value).toBe('first')
  emit('onTabSwitched', 'second', 1, 0)
  expect(activeTabId.value).toBe('second')
})

it('the host switching to no tab clears the active tab', () => {
  const emit = listen()
  emit('onTabSwitched', 'only', 10, 0)
  emit('onTabSwitched', null, 11, 0)
  expect(activeTabId.value).toBeNull()
})

it('a tab missing from the host tab list is released like a closed tab', () => {
  const emit = listen()
  emit('onTabCreated', tab('gone'))
  emit('onTabCreated', tab('kept'))
  emit('onTabSwitched', 'gone', 20, 0)
  emit('onJsonlEntries', 'gone', [{ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }])
  showQuestion('gone', 'askUser', 'q1', { tabId: 'gone' })
  expect(jsonlEntriesByTab.value.has('gone')).toBe(true)
  emit('onTabListChanged', [tab('kept')])
  expect(tabs.value.map(t => t.id)).toEqual(['kept'])
  expect(jsonlEntriesByTab.value.has('gone')).toBe(false)
  expect(activeWidgets.value).toEqual([])
  expect(activeTabId.value).toBe('kept')
})
