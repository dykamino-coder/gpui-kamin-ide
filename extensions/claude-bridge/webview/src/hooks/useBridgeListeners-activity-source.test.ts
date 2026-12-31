import { streamRetry } from '../signals/stream-retry'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
// A real save is a 200 ms debounce that reads `window` (none here) and would fire after the test.
vi.mock('../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))
import { useBridgeListeners } from './useBridgeListeners'
import { getJsonlEntries } from '../signals/jsonl'
import { tabActivity } from '../signals/ui'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

// Where a tab's working state comes from belongs to the running process: the
// CLI's lifecycle hooks when it sends them, its terminal title otherwise. A new
// process (an engine switch, a restart) or a closed tab starts over; one that
// announced hooks once does not bind the tab's next engine to them.

// Closing a tab schedules a debounced save. This Node fixture has no webview.
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  for (const cleanup of effects.splice(0)) cleanup()
  vi.useRealTimers()
})

function listen() {
  const listeners = new Map<string, (...args: any[]) => void>()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  return (name: string, ...args: unknown[]) => listeners.get(name)!(...args)
}
const working = (tabId: string) => tabActivity.value.get(tabId)?.isWorking

it('a restarted process reports its own activity, not under the previous one\'s hooks', () => {
  const emit = listen()
  emit('onSessionActivity', 'restarted', { hookDriven: true, isWorking: false })
  emit('onSessionRestarted', 'restarted', { engine: 'codex' })
  emit('onSessionActivity', 'restarted', { rawTitle: 'working', isWorking: true })
  expect(working('restarted')).toBe(true)
})

it('an in-place model change keeps the process and its hooks', () => {
  const emit = listen()
  emit('onSessionActivity', 'in-place', { hookDriven: true, isWorking: false })
  emit('onSessionRestarted', 'in-place', { model: 'other', inPlace: true })
  emit('onSessionActivity', 'in-place', { rawTitle: 'spinner', isWorking: true })
  expect(working('in-place')).toBe(false)
})

it('a closed tab forgets that its process sent hooks', () => {
  const emit = listen()
  emit('onSessionActivity', 'closed', { hookDriven: true, isWorking: false })
  emit('onTabClosed', 'closed')
  emit('onSessionActivity', 'closed', { hookDriven: true, isWorking: true })
  expect(working('closed')).toBeUndefined()
  emit('onTabCreated', { id: 'closed', label: 'new process', status: 'connected' })
  emit('onSessionActivity', 'closed', { rawTitle: 'working', isWorking: true })
  expect(working('closed')).toBe(true)
})

it('drops old retry notices on a process change and ignores frames after close', () => {
  const emit = listen()
  const id = 'retry-tab'
  emit('onStreamingStatus', id, { code: 429 })
  expect(streamRetry.peek().has(id)).toBe(true)
  emit('onSessionRestarted', id, { engine: 'codex' })
  expect(streamRetry.peek().has(id)).toBe(false)
  emit('onStreamingStatus', id, { code: 503 })
  emit('onTabClosed', id)
  emit('onStreamingStatus', id, { code: 429 })
  expect(streamRetry.peek().has(id)).toBe(false)
})

it.each([
  ['onSessionRestarted', { inPlace: false }],
  ['onStreamingStatus', { reconnect: { attempt: 1, limit: 3 } }],
  ['onSessionActivity', { hookDriven: true, isWorking: false }],
] as const)('reveals the received text on %s even without a final frame', (event, payload) => {
  const emit = listen()
  const id = 'paused-' + event
  emit('onTabCreated', { id, status: 'connected' })
  emit('onStreamingEntry', id, { type: 'assistant', uuid: 'live', __streaming: true, __streamingActiveBlock: 0,
    message: { id: 'answer', role: 'assistant', content: [{ type: 'text', text: '[x](url' }] } })
  const row = () => getJsonlEntries(id)[0]
  emit('onSessionRestarted', id, { inPlace: true })
  expect(row()?.__streaming).toBe(true)
  emit(event, id, payload)
  expect(row()?.__streaming).toBe(false)
  emit('onStreamingDelta', id, { msgId: 'answer', blockIdx: 0, appendText: ')', kind: 'text' })
  expect(row()).toMatchObject({ __streaming: true, message: { content: [{ text: '[x](url)' }] } })
  emit('onTabClosed', id)
})
