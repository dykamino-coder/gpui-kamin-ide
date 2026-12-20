import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[], active: { value: 'a' }, ready: { value: new Map<string, boolean>() },
  queue: { value: new Map() }, clear: vi.fn(), abort: vi.fn() }))
vi.mock('preact/hooks', () => ({ useEffect: (fn: () => (() => void)) => f.cleanups.push(fn()) }))
vi.mock('../signals/tabs', () => ({ activeTabId: f.active, tabs: { value: [{ id: 'a', status: 'connected' }] } }))
vi.mock('../signals/connection', () => ({ tabPromptReady: f.ready }))
vi.mock('../signals/queue', () => ({ localQueue: f.queue, clearLocalQueue: f.clear }))
vi.mock('../signals/jsonl', () => ({ abortStreamingForTab: f.abort }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
vi.mock('../signals/submissions', () => ({ submissions: { peek: () => new Map(), value: new Map() } }))
vi.mock('../lib/draft-owner', () => ({ returnToDraft: vi.fn() }))
import { useGlobalEscapeCancel } from './useGlobalEscapeCancel'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

let doc: EventTarget
// Escape stops the turn through escapeSession (which also returns the queue).
const bridge = { interruptSession: vi.fn(), sendInput: vi.fn() }
Object.assign(bridge, { escapeSession: bridge.interruptSession })
function key(repeat = false): Event {
  return Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', code: 'Escape', repeat })
}
beforeEach(() => {
  vi.useFakeTimers()
  doc = Object.assign(new EventTarget(), { activeElement: null, getElementById: () => null })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', new EventTarget())
  f.ready.value = new Map([['a', false]])
  f.queue.value = new Map(); vi.clearAllMocks()
  useGlobalEscapeCancel(bridge as unknown as KaminBridgeApi)
})
afterEach(() => { f.cleanups.splice(0).forEach(fn => fn()); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('does not interrupt when an overlay already consumed Escape', () => {
  const event = key(); event.preventDefault(); doc.dispatchEvent(event)
  expect(bridge.interruptSession).not.toHaveBeenCalled()
})

it('does not turn a held Escape into repeated cancellation or close multiple layers', async () => {
  doc.dispatchEvent(key()); doc.dispatchEvent(key(true)); doc.dispatchEvent(key(true))
  expect(bridge.interruptSession).toHaveBeenCalledTimes(1)
  doc.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Escape' }))
  bridge.interruptSession.mockClear()
  const { registerEscapeLayer, escapePriority } = await import('../../shared/escape-router')
  const menu = vi.fn()
  const release = registerEscapeLayer(escapePriority.menu, () => { menu(); release() })
  doc.dispatchEvent(key()); doc.dispatchEvent(key(true))
  expect(menu).toHaveBeenCalledOnce()
  expect(bridge.interruptSession).not.toHaveBeenCalled()
  doc.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Escape' }))
  doc.dispatchEvent(key())
  expect(bridge.interruptSession).toHaveBeenCalledOnce()
})
