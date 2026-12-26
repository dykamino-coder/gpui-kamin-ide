// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
import { useInit } from './useInit'
import { tabJsonlLive } from '../signals/agents'
import { clearJsonlEntries, forgetJsonlTab } from '../signals/jsonl'
import { initializing } from '../signals/ui'
import { activeTabId, applyTabSwitch, tabs } from '../signals/tabs'

const flush = async () => { for (let i = 0; i < 10; i++) await act(() => Promise.resolve()) }

function bridge() {
  let folderChanged: ((epoch: number) => void) | undefined
  const api = {
    listSkills: vi.fn(async () => []),
    getLayout: vi.fn(async () => ({})),
    setLayout: vi.fn(),
    getConfig: vi.fn(async () => ({ serverUrl: 'http://x', token: 't' })),
    listTabs: vi.fn(async () => [{ id: 'a', label: 'A', status: 'connected', createdAt: '2026-12-01' }]),
    restoreTabsState: vi.fn(async () => []),
    getActiveTab: vi.fn(async () => 'a'),
    requestJsonlReplay: vi.fn(),
    showNotification: vi.fn(),
    onWorkspaceFolderChanged: vi.fn((callback: (epoch: number) => void) => {
      folderChanged = callback
      return () => { folderChanged = undefined }
    }),
  }
  return {
    api,
    switchFolder() { folderChanged?.(1) },
    subscribed: () => folderChanged !== undefined,
  }
}
function Probe({ api }: { api: ReturnType<typeof bridge>['api'] }) {
  useInit(api as unknown as KaminBridgeApi, 'chat')
  return null
}

let root: HTMLDivElement
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  initializing.value = true
  tabs.value = []
  activeTabId.value = null
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  tabJsonlLive.value = new Set()
  forgetJsonlTab('warm')
})

it('a folder switch repeats the cold-start reads without a global skills scan', async () => {
  const f = bridge()
  act(() => render(<Probe api={f.api} />, root))
  await flush()
  const reads = (name: keyof typeof f.api) => (f.api[name] as ReturnType<typeof vi.fn>).mock.calls.length
  const before = { config: reads('getConfig'), tabs: reads('listTabs'), active: reads('getActiveTab'), replay: reads('requestJsonlReplay') }

  let loaderShown = false
  const stop = initializing.subscribe((value) => { if (value) loaderShown = true })
  loaderShown = false
  act(() => f.switchFolder())
  await flush()
  stop()

  expect(reads('getConfig')).toBe(before.config + 1)
  expect(reads('listTabs')).toBe(before.tabs + 1)
  expect(reads('getActiveTab')).toBe(before.active + 1)
  expect(reads('requestJsonlReplay')).toBe(before.replay + 1)
  expect(f.api.listSkills).not.toHaveBeenCalled()
  expect(loaderShown).toBe(false)
  expect(activeTabId.value).toBe('a')
})

it.each(['console', 'plan', 'todos', 'agents', 'toolsUsage'] as const)('loads only what %s consumes', async section => {
  const f = bridge()
  function Tool() {
    useInit(f.api as unknown as KaminBridgeApi, 'tools', section)
    return null
  }
  // A sequenced switch already delivered by the host wins over the init snapshot.
  activeTabId.value = 'a'
  act(() => render(<Tool />, root))
  await flush()
  act(() => f.switchFolder())
  await flush()
  expect(activeTabId.value).toBe('a')
  expect(f.api.listSkills).not.toHaveBeenCalled()
  expect(f.api.requestJsonlReplay.mock.calls).toEqual(section === 'console' ? [] : [['a'], ['a']])
})

it('loads only the visible tool history, including a previously evicted tab', async () => {
  const f = bridge()
  const [first] = await f.api.listTabs()
  f.api.listTabs.mockResolvedValue([first, ...Array.from({ length: 99 }, (_, i) => ({ ...first, id: String(i) }))])
  function Tool() {
    useInit(f.api as unknown as KaminBridgeApi, 'tools', 'todos')
    return null
  }
  activeTabId.value = 'a'
  act(() => render(<Tool />, root))
  await flush()
  const calls = f.api.requestJsonlReplay.mock.calls
  expect(calls).toEqual([['a']])
  activeTabId.value = '1'
  activeTabId.value = '2'
  await flush()
  tabJsonlLive.value = new Set(['warm'])
  activeTabId.value = 'warm'
  await flush()
  expect(calls).toEqual([['a'], ['2']])
  activeTabId.value = null
  await flush()
  clearJsonlEntries('warm')
  activeTabId.value = 'warm'
  await flush()
  activeTabId.value = '3'
  act(() => render(null, root))
  activeTabId.value = '4'
  await flush()
  expect(calls).toEqual([['a'], ['2'], ['warm']])
})

// Hidden while a chat of another folder was opened, the page got neither its
// `tab:switched` nor the repeat: the start reply after the folder change is
// what tells it, and it kept the previous chat.
it('shows the chat opened in another folder while the page was hidden', async () => {
  const f = bridge()
  const [tab] = await f.api.listTabs()
  const start = { tabs: [tab], active: 'a', seq: 11 }
  const getStartState = async () => ({
    config: { serverUrl: 'http://x', token: 't' }, tabs: start.tabs, persisted: [],
    activeTabId: start.active, activeSwitch: { seq: start.seq, generation: 1 },
  })
  act(() => render(<Probe api={{ ...f.api, getStartState } as never} />, root))
  await flush()
  applyTabSwitch('a', 12, 1)
  Object.assign(start, { tabs: [tab, { ...tab, id: 'b' }], active: 'b', seq: 13 })
  act(() => f.switchFolder())
  await flush()
  expect(activeTabId.value).toBe('b')
  expect(f.api.requestJsonlReplay).toHaveBeenLastCalledWith('b')

  // A switch that came after the reply was made still wins over it.
  applyTabSwitch('a', 15, 1)
  start.seq = 14
  act(() => f.switchFolder())
  await flush()
  expect(activeTabId.value).toBe('a')
})

it('the subscription ends with the page', async () => {
  const f = bridge()
  act(() => render(<Probe api={f.api} />, root))
  await flush()
  expect(f.subscribed()).toBe(true)
  act(() => render(null, root))
  expect(f.subscribed()).toBe(false)
})
