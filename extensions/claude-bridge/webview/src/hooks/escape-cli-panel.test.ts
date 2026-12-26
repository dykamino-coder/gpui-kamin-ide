import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[] }))
vi.mock('preact/hooks', () => ({ useEffect: (fn: () => (() => void)) => f.cleanups.push(fn()) }))
import { tabPromptReady } from '../signals/connection'
import { activeTabId, tabs } from '../signals/tabs'
import { tabActivity, tabWaiting } from '../signals/ui'
import { useGlobalEscapeCancel } from './useGlobalEscapeCancel'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const bridge = { escapeSession: vi.fn(), sendInput: vi.fn() }
let doc: EventTarget
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  doc = Object.assign(new EventTarget(), { activeElement: null, getElementById: () => null })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', new EventTarget())
  tabs.value = [{ id: 'a', status: 'connected' }] as typeof tabs.value
  activeTabId.value = 'a'
  tabPromptReady.value = new Map([['a', false]])
  useGlobalEscapeCancel(bridge as unknown as KaminBridgeApi)
})
afterEach(() => {
  f.cleanups.splice(0).forEach(fn => fn())
  tabs.value = []; activeTabId.value = null
  tabPromptReady.value = new Map(); tabWaiting.value = new Map(); tabActivity.value = new Map()
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals()
})

function press(state: { waiting: boolean; working: boolean }): void {
  tabWaiting.value = new Map([['a', state.waiting]])
  tabActivity.value = new Map([['a', { isWorking: state.working }]]) as unknown as typeof tabActivity.value
  doc.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', code: 'Escape', repeat: false }))
  vi.advanceTimersByTime(1000)
}

it('closes a CLI panel with Escape alone', () => {
  press({ waiting: true, working: false })
  expect(bridge.escapeSession).toHaveBeenCalledTimes(1)
  expect(bridge.sendInput).not.toHaveBeenCalled()
})

it.each([{ waiting: false, working: true }, { waiting: true, working: true }])(
  'clears the CLI input line after stopping a turn: %j', (state) => {
    press(state)
    expect(bridge.escapeSession).toHaveBeenCalledTimes(1)
    expect(bridge.sendInput).toHaveBeenCalledWith('a', '\x15')
  })
