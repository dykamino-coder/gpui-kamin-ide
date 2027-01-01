import { endEngineSwitch } from '../signals/engine-switch'
import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { sendMessageToTab } from './send-message'
import { installCommandApi, type BridgeCommandApi } from './command-api'
import { jsonlEntriesByTab, setArchivedView } from '../signals/jsonl'
import { activeTabId, switchTabLocal, tabs } from '../signals/tabs'

const state = vi.hoisted(() => ({ activeTabId: 'a', boundTabId: 'a', busy: false, queued: 0, resumeNotFound: false, refusal: undefined as 'session-limit' | undefined }))
vi.mock('./command-state', () => ({ snapshot: () => state }))
vi.mock('./send-message', () => ({ sendMessageToTab: vi.fn() }))
vi.mock('./stop-turn', () => ({ stopTurn: vi.fn() }))
vi.mock('./open-segment', () => ({ openDisplaySegment: vi.fn() }))
vi.mock('@bridge/storage', () => ({ storage: { get: () => null, set: () => {} } }))

afterEach(() => {
  setArchivedView('a', null)
  switchTabLocal(null)
  state.activeTabId = state.boundTabId = 'a'
  state.refusal = undefined
  state.resumeNotFound = false
  state.busy = false
  vi.useRealTimers()
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
  vi.unstubAllGlobals()
})

it('selects an existing tab in both host and view and rejects a superseded wait', async () => {
  vi.useFakeTimers()
  const win = {} as { bridgeCmd: BridgeCommandApi }
  vi.stubGlobal('window', win)
  const switchTab = vi.fn((id: string) => { state.activeTabId = id })
  installCommandApi({ switchTab } as unknown as KaminBridgeApi)
  tabs.value = [{ id: 'a' }, { id: 'b' }] as typeof tabs.value
  const pending = win.bridgeCmd.switchTab('b')
  expect(activeTabId.value).toBe('b')
  expect(switchTab).toHaveBeenCalledExactlyOnceWith('b', expect.any(String))
  const rejected = expect(pending).rejects.toThrow(/active tab changed/i)
  state.activeTabId = 'a'
  await vi.advanceTimersByTimeAsync(200)
  await rejected
  await expect(win.bridgeCmd.switchTab('missing')).rejects.toThrow(/no tab/)
  expect(switchTab).toHaveBeenCalledTimes(1)
})

it('stops a switch on session refusal without waiting for the idle timeout', async () => {
  vi.useFakeTimers()
  const win = {} as { bridgeCmd: BridgeCommandApi }
  vi.stubGlobal('window', win)
  installCommandApi({ switchTab: vi.fn() } as unknown as KaminBridgeApi)
  tabs.value = [{ id: 'a' }] as typeof tabs.value
  state.busy = true
  const pending = win.bridgeCmd.switchTab('a')
  const rejected = expect(pending).rejects.toMatchObject({ code: 'SESSION_LIMIT' })
  state.refusal = 'session-limit'
  await vi.advanceTimersByTimeAsync(100)
  expect(vi.getTimerCount()).toBe(0)
  await rejected
})

it('reports a missing conversation during a switch and refuses sends without optimistic delivery', async () => {
  vi.useFakeTimers()
  const win = {} as { bridgeCmd: BridgeCommandApi }
  vi.stubGlobal('window', win)
  installCommandApi({ switchTab: vi.fn() } as unknown as KaminBridgeApi)
  tabs.value = [{ id: 'a' }] as typeof tabs.value
  state.busy = true
  const pending = win.bridgeCmd.switchTab('a')
  const error = { code: 'RESUME_NOT_FOUND' }
  const refused = expect(pending).rejects.toMatchObject(error)
  state.resumeNotFound = true
  tabs.value = [{ id: 'a', status: 'error', resumeNotFound: true }] as typeof tabs.value
  await vi.advanceTimersByTimeAsync(100)
  expect(vi.getTimerCount()).toBe(0)
  await refused
  expect(win.bridgeCmd.tabs()[0]?.resumeNotFound).toBe(true)
  expect(() => win.bridgeCmd.send('test', 'a')).toThrow(expect.objectContaining(error))
  await expect(win.bridgeCmd.sendAndWait('test', 'a')).rejects.toMatchObject(error)
  expect(sendMessageToTab).not.toHaveBeenCalled()
})

it('finishes selecting a bound idle chat without a post-turn delay', async () => {
  vi.useFakeTimers()
  const win = {} as { bridgeCmd: BridgeCommandApi }
  vi.stubGlobal('window', win)
  const switchTab = vi.fn((id: string) => { state.activeTabId = state.boundTabId = id })
  installCommandApi({ switchTab } as unknown as KaminBridgeApi)
  tabs.value = [{ id: 'a' }, { id: 'b' }] as typeof tabs.value
  const done = vi.fn()
  void win.bridgeCmd.switchTab('b').then(done)
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalledOnce()
})

it('routes direct model picks through the current idle chat and excludes archived history', () => {
  const win = {} as { bridgeCmd: BridgeCommandApi }
  vi.stubGlobal('window', win)
  const changeModel = vi.fn()
  installCommandApi({ changeModel } as unknown as KaminBridgeApi)
  tabs.value = [{ id: 'a', engine: 'codex' }] as typeof tabs.value
  jsonlEntriesByTab.value = new Map([['a', [
    { type: 'user', uuid: 'turn' },
    { type: 'assistant', message: { id: 'reply', role: 'assistant', content: 'visible' } },
  ]]])
  expect(() => win.bridgeCmd.changeModel('a', 'bad id', 'codex')).toThrow(/invalid engine or model/i)
  expect(changeModel).not.toHaveBeenCalled()
  const pick = () => win.bridgeCmd.changeModel('a', 'opus', 'claude')
  state.busy = true
  expect(pick).toThrow(/not ready/)
  state.busy = false
  state.boundTabId = 'b'
  expect(pick).toThrow(/not ready/)
  state.boundTabId = 'a'
  expect(changeModel).not.toHaveBeenCalled()
  pick()
  expect(changeModel.mock.calls[0]?.[3].entries[0].message.content).toBe('visible')
  win.bridgeCmd.changeModel('a', 'gpt', 'codex')
  expect(changeModel).toHaveBeenLastCalledWith('a', 'gpt', 'codex')
  // One switch of a chat at a time: the next one waits for the outcome.
  expect(pick).toThrow(/switch of this chat is running/)
  endEngineSwitch('a')
  setArchivedView('a', '2026-01-01')
  pick()
  expect(changeModel).toHaveBeenLastCalledWith('a', 'opus', 'claude')
  endEngineSwitch('a')
})
