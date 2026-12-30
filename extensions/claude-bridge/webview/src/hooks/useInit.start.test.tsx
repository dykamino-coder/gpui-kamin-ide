// @vitest-environment jsdom
// A chat learns everything its first screen needs from ONE reply asked when the
// page loads (view:start), instead of four reads asked one after another behind
// the page's other start requests (~2 s on a cold open). It asks no replay
// itself: the shown chat's history follows the start reply, and each other
// chat's is asked by its viewer when it is shown.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, StartState } from '@kamin/bridge-contracts/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
vi.mock('../lib/webview-api', async original => ({ ...await original<typeof import('../lib/webview-api')>(), isBrowserHost: () => true }))
import { useInit } from './useInit'
import { askStartState, takeStartReplay } from '../lib/start-state'
import { filePanelSplit, initFailure, initializing, hasToken } from '../signals/ui'
import { tabScrollMemory, rememberScroll } from '../signals/scroll-memory'
import { isTurnStepsOpen, toggleTurnSteps, turnStepsOpen, turnStepsMode } from '../signals/turn-steps'
import { lastModelNames, namingModels } from '../signals/agent'
import { tabs, activeTabId } from '../signals/tabs'
import { activeSelection, hostEditorSelection } from '../signals/file-viewer'
import { boundTabId } from '../signals/session-binding'

const flush = async () => { for (let i = 0; i < 30; i++) await act(() => Promise.resolve()) }
const tab = (id: string) => ({ id, label: id, status: 'connected', createdAt: '2026-12-01' })
const start: StartState = {
  config: { serverUrl: 'http://x', token: 't' } as StartState['config'],
  tabs: [tab('a'), tab('b'), tab('c')] as StartState['tabs'],
  persisted: [],
  activeTabId: 'b',
}

function bridge(over: Partial<Record<string, unknown>> = {}) {
  return {
    listSkills: vi.fn(async () => []),
    getLayout: vi.fn(async () => ({})),
    setLayout: vi.fn(),
    getStartState: vi.fn(async () => start),
    getConfig: vi.fn(async () => start.config),
    listTabs: vi.fn(async () => start.tabs),
    restoreTabsState: vi.fn(async () => []),
    getActiveTab: vi.fn(async () => 'b'),
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
    ...over,
  }
}
function Probe({ api }: { api: ReturnType<typeof bridge> }) {
  useInit(api as unknown as KaminBridgeApi, 'chat')
  return null
}

let root: HTMLDivElement
beforeEach(() => {
  hostEditorSelection.value = null
  lastModelNames.value = {}
  root = document.createElement('div')
  document.body.append(root)
  initializing.value = true
  initFailure.value = null
  tabs.value = []
  activeTabId.value = null
  boundTabId.value = null
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})

it('the start reply asked at load is the only start read, and the chat asks only its own tab first', async () => {
  const api = bridge()
  askStartState(api.getStartState)
  act(() => render(<Probe api={api} />, root))
  await flush()

  expect(activeTabId.value).toBe('b')
  expect(hasToken.value).toBe(true)
  expect(tabs.value.map((t) => t.id)).toEqual(['a', 'b', 'c'])
  expect(api.getStartState, 'asked once, at load').toHaveBeenCalledTimes(1)
  for (const read of [api.getConfig, api.listTabs, api.restoreTabsState, api.getActiveTab]) expect(read).not.toHaveBeenCalled()
  // No replay of every open chat ahead of the first screen.
  expect(api.requestJsonlReplay).not.toHaveBeenCalled()

  // Nor after it: each other chat is asked by its viewer when it is shown.
  act(() => { boundTabId.value = 'b' })
  act(() => { boundTabId.value = 'a' })
  expect(api.requestJsonlReplay).not.toHaveBeenCalled()
})

it.each(['a', 'b'])('the first frame takes only its editor from the start reply for %s', async tabId => {
  const selection = { path: 'about.html', startLine: 1, endLine: 1, text: '' }
  const activeSwitch = { seq: tabId === 'a' ? 1 : 2, generation: 0 }
  const api = bridge({ getStartState: async () => ({ ...start, activeSwitch, editor: { tabId, selection } }) })
  const seen: unknown[] = []
  const stop = activeTabId.subscribe(id => { if (id) seen.push(activeSelection.peek()) })
  try {
    askStartState(api.getStartState)
    act(() => render(<Probe api={api} />, root))
    await flush()
    expect(seen).toEqual([tabId === 'b' ? selection : null])
  } finally { stop() }
})

it('has the real model label when the first tab snapshot arrives, even if layout IPC stalls', async () => {
  const astra = { model: 'gpt-6.3-astra', id: 'astra', displayName: 'GPT-6.3 Astra' }
  const layout = { engineModelNames: { codex: [astra] } }
  const api = bridge({
    getStartState: vi.fn(async () => ({ ...start, layout })),
    getLayout: vi.fn(() => new Promise(() => {})),
  })
  const seen: (string | undefined)[] = []
  const stop = tabs.subscribe(list => { if (list.length) seen.push(namingModels('codex')[0]?.displayName) })
  try {
    askStartState(api.getStartState)
    act(() => render(<Probe api={api} />, root))
    await flush()
    expect(seen).toEqual([astra.displayName])
    expect(api.getLayout).not.toHaveBeenCalled()
  } finally { stop() }
})

it('a layout saved with the removed hideSystemLines setting still restores everything else', async () => {
  const layout = { hideSystemLines: false, filePanelSplit: 0.3, turnSteps: 'expanded' } as StartState['layout']
  const api = bridge({ getStartState: vi.fn(async () => ({ ...start, layout })) })
  askStartState(api.getStartState)
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(initFailure.value).toBeNull()
  expect(tabs.value).toHaveLength(3)
  expect(filePanelSplit.value).toBe(0.3)
  expect(turnStepsMode.value).toBe('expanded')
  expect(api.setLayout).not.toHaveBeenCalled()
})

it('a host without the start reply is read the old way', async () => {
  const api = bridge({ getStartState: vi.fn(async () => { throw new Error('Unsupported invoke channel: view:start') }) })
  askStartState(api.getStartState)
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(initFailure.value).toBeNull()
  expect(api.getLayout).toHaveBeenCalledTimes(1)
  expect(api.getConfig).toHaveBeenCalledTimes(1)
  expect(api.listTabs).toHaveBeenCalledTimes(1)
  expect(api.getActiveTab).toHaveBeenCalledTimes(1)
})

it('saved pins the host could not read are reported, not taken as none', async () => {
  const api = bridge({ getStartState: vi.fn(async () => ({ ...start, persisted: null })) })
  ;(window as { kaminBridge?: unknown }).kaminBridge = api
  askStartState(api.getStartState)
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(api.showNotification).toHaveBeenCalled()
  expect(initFailure.value).toBeNull()
  delete (window as { kaminBridge?: unknown }).kaminBridge
})

it('the tab whose history the host already sends is not asked for a second time', async () => {
  const api = bridge({ getStartState: vi.fn(async () => ({ ...start, replayingTabId: 'b' })) })
  askStartState(api.getStartState)
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(takeStartReplay('a')).toBe(false)
  expect(takeStartReplay('b')).toBe(true)
  expect(takeStartReplay('b'), 'only once: a later refill asks again').toBe(false)
})

it('restores this tab’s fold and anchor before showing it and flushes only changed keys on pagehide', async () => {
  const place = { atBottom: false, scrollTop: 321, anchor: { key: 'row', offset: -4 } }
  const key = JSON.stringify(['b', 'steps-row', null])
  const stored = JSON.stringify(['tab:b', 'steps-row', null])
  const reading = { places: [['b', place]], steps: [[key, true]] }
  const api = bridge({ getStartState: async () => ({ ...start, layout: { turnSteps: 'folded', reading } }) })
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(initFailure.value).toBeNull()
  activeTabId.value = 'b'
  expect(turnStepsOpen.peek().get(stored)).toBe(true)
  expect(tabScrollMemory.get('b')).toEqual(place)
  expect(isTurnStepsOpen('steps-row')).toBe(true)
  activeTabId.value = 'a'
  expect(isTurnStepsOpen('steps-row')).toBe(false)
  expect(tabScrollMemory.has('a')).toBe(false)
  activeTabId.value = 'b'
  toggleTurnSteps('steps-row')
  expect(api.setLayout).toHaveBeenCalledWith({ reading: { steps: [[stored, false]] } })
  rememberScroll('b', { atBottom: true, scrollTop: 900 })
  window.dispatchEvent(new Event('pagehide'))
  expect(api.setLayout).toHaveBeenCalledWith({ reading: { places: [['tab:b', { atBottom: true, scrollTop: 900, changedAt: expect.any(Number) }]] } })
  expect(api.getLayout).not.toHaveBeenCalled()
  turnStepsOpen.value = new Map()
  tabScrollMemory.delete('b')
})

it.each(['unbound', 'later'])('restores position and steps after start (%s)', async phase => {
  const place = { scrollTop: 81, atBottom: false }
  const key = JSON.stringify(['new', 'same', null])
  const initial = phase === 'later' ? [] : [tab('new')]
  const getLayout = vi.fn(async () => ({ reading: { places: [['new', place]], steps: [[key, true]] } }))
  const api = bridge({
    getStartState: async () => ({ ...start, tabs: initial, activeTabId: initial[0]?.id, layout: {} }),
    getLayout,
  })
  act(() => render(<Probe api={api} />, root))
  await flush()
  expect(getLayout).not.toHaveBeenCalled()
  const chat = { ...tab('new'), conversationId: 'A' }
  act(() => {
    tabs.value = [chat] as typeof tabs.value
    activeTabId.value = 'new'
  })
  await flush()
  expect(tabScrollMemory.get('new')?.scrollTop).toBe(81)
  expect(isTurnStepsOpen('same')).toBe(true)
  tabs.value = [{ ...chat, label: 'renamed' }] as typeof tabs.value
  expect(getLayout).toHaveBeenCalledOnce()
  turnStepsOpen.value = new Map()
  tabScrollMemory.delete('new')
})
