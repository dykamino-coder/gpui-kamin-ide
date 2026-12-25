import { afterEach, expect, it, vi } from 'vitest'
const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { useBridgeListeners } from './useBridgeListeners'
import { effortShown } from '@kamin/bridge-client/composer'
import { engineInfo } from '../signals/agent'
import { tabs } from '../signals/tabs'
import type { KaminBridgeApi, SessionRestarted, TabInfo } from '@kamin/bridge-contracts/types'

afterEach(() => { for (const cleanup of effects.splice(0)) cleanup() })

function openChat() {
  const listeners = new Map<string, (tabId: string, data: SessionRestarted) => void>()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (tabId: string, data: SessionRestarted) => void) => { listeners.set(name, callback); return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  tabs.value = [{ id: 't1', engine: 'antigravity', model: 'gemini-4-neon-high', effort: 'high' } as unknown as TabInfo]
  return (data: SessionRestarted) => listeners.get('onSessionRestarted')!('t1', data)
}

it('stops showing the old effort when the new model runs without one', () => {
  const report = openChat()
  report({ sessionId: 's2', model: 'claude-sonnet-5', effort: null })
  expect(tabs.value[0]!.model).toBe('claude-sonnet-5')
  expect(effortShown(engineInfo(tabs.value[0]!.engine), tabs.value[0], undefined).name).toBe('Auto')
})

it('keeps the effort when a report leaves it out', () => {
  const report = openChat()
  report({ sessionId: 's2', model: 'gemini-4-neon-high' })
  expect(effortShown(engineInfo(tabs.value[0]!.engine), tabs.value[0], undefined).name).toBe('High')
})
