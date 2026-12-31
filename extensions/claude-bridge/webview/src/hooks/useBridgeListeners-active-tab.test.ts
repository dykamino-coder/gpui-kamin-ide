import { afterEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
// A real save is a 200 ms debounce that reads `window` (none here) and would fire after the test.
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
import { useBridgeListeners } from './useBridgeListeners'
import { activeTabId, previewChat, switchTabLocal, tabs } from '../signals/tabs'
import { tabPromptReady } from '../signals/connection'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { activeWidgets, showQuestion } from '../signals/widgets'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import { askCard } from '../signals/question-cards.test-support'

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
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  return (name: string, ...args: unknown[]) => { for (const heard of listeners.get(name)!) heard(...args) }
}
const tab = (id: string): TabInfo => ({ id, label: id, cwd: '/project', folderName: 'project', createdAt: '2026-12-09', status: 'connected' } as TabInfo)

it('a waiting mark refreshes the list without turning a busy prompt into a ready one', () => {
  const emit = listen()
  const live = { ...tab('busy'), sessionId: 'one' }
  emit('onTabListChanged', [live])
  expect(tabPromptReady.value.get(live.id)).toBe(true)
  emit('onSessionActivity', live.id, { hookDriven: true, isWorking: true, promptReady: false })
  emit('onTabListChanged', [{ ...live, label: 'New title' }])
  expect(tabPromptReady.value.get(live.id)).toBe(false)
  emit('onConnectionStateChange', live.id, { status: 'connected', sessionId: 'one' })
  expect(tabPromptReady.value.get(live.id)).toBe(false)
  emit('onTabListChanged', [{ ...live, sessionId: 'two' }])
  expect(tabPromptReady.value.get(live.id)).toBe(true)
})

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
  showQuestion('gone', 'askUser', 'q1', askCard('gone', 'q1'))
  expect(jsonlEntriesByTab.value.has('gone')).toBe(true)
  emit('onTabListChanged', [tab('kept')])
  expect(tabs.value.map(t => t.id)).toEqual(['kept'])
  expect(jsonlEntriesByTab.value.has('gone')).toBe(false)
  expect(activeWidgets.value).toEqual([])
  expect(activeTabId.value).toBeNull()
  emit('onTabSwitched', 'kept', 21, 0)
  expect(activeTabId.value).toBe('kept')
})

it('returns from Zen to the host choice, regardless of the last row in the list', () => {
  const emit = listen()
  for (const id of ['a', 'b', 'c']) emit('onTabCreated', tab(id))
  emit('onTabSwitched', 'a', 22, 0)
  emit('onTabListChanged', [tab('b'), tab('c')])
  expect(activeTabId.value).toBeNull()
  emit('onTabSwitched', 'b', 23, 0)
  expect(activeTabId.value).toBe('b')
})

it('keeps startup readiness with the right tab across rapid switches and a late event after close', () => {
  const emit = listen()
  switchTabLocal(null)
  emit('onTabCreated', tab('alpha'))
  emit('onTabCreated', tab('beta'))
  emit('onTabSwitched', 'alpha', 30, 0)
  emit('onSessionActivity', 'beta', { hookDriven: true, promptReady: false })
  emit('onTabSwitched', 'beta', 31, 0)
  emit('onSessionActivity', 'alpha', { hookDriven: true, promptReady: true, isWorking: false })
  expect(activeTabId.value).toBe('beta')
  expect(tabPromptReady.value.get('beta')).toBe(false)
  emit('onTabSwitched', 'alpha', 32, 0)
  emit('onTabSwitched', 'beta', 31, 0)
  expect(activeTabId.value).toBe('alpha')
  expect(tabPromptReady.value.get('alpha')).toBe(true)
  emit('onTabClosed', 'alpha')
  emit('onSessionActivity', 'alpha', { hookDriven: true, promptReady: true })
  expect(tabPromptReady.value.has('alpha')).toBe(false)
})

it('dropping the preview from a list cannot settle the next cold click', () => {
  const emit = listen()
  const confirmed = tab('confirmed')
  emit('onTabCreated', confirmed)
  emit('onTabCreated', { ...tab('preview'), chatKey: 'warm' })
  emit('onTabSwitched', 'confirmed', 33, 0)
  previewChat('warm', 'preview', 1)
  expect(activeTabId.peek()).toBe('preview')
  previewChat(null, 'cold', 2)
  emit('onTabListChanged', [confirmed])
  expect(activeTabId.peek()).toBeNull()
  previewChat(null, null, 2)
  expect(activeTabId.peek()).toBe('confirmed')
})
