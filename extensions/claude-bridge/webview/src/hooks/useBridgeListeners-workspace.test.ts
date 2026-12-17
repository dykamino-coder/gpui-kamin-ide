import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'
import { EVENT } from '@kamin/bridge-contracts/page-events'

const state = vi.hoisted(() => ({
  effects: [] as Array<() => void>,
  receivers: new Set<(frame: unknown) => void>(),
  postMessage: vi.fn(),
  privatePort: true,
}))
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => state.effects.push(fn()) }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
vi.mock('../lib/webview-api', () => ({
  sendToWorkspaceHost: (api: { postMessage(message: unknown): void }, channel: string, ...args: unknown[]) => api.postMessage({ kind: 'send', channel, args }),
  vscodeApi: {
  postMessage: state.postMessage,
  get onHostMessage() {
    return state.privatePort ? (receiver: (frame: unknown) => void) => {
      state.receivers.add(receiver)
      return () => state.receivers.delete(receiver)
    } : undefined
  },
} }))
import { useBridgeListeners } from './useBridgeListeners'
import { activeWidgets } from '../signals/widgets'
import { activeTabId, tabs } from '../signals/tabs'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { showToast } from '../signals/toasts'

afterEach(() => {
  for (const cleanup of state.effects.splice(0)) cleanup()
  activeWidgets.value = []
  activeTabId.value = null
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
  state.receivers.clear()
  state.privatePort = true
  vi.clearAllMocks()
})

it('shows the employee the failed tool and its actual reason', () => {
  let activity!: (tab: string, call: any) => void
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name === 'onMcpActivity') return (callback: typeof activity) => { activity = callback; return () => {} }
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  activity('tab', { status: 'started', toolName: 'Write' })
  activity('tab', { status: 'completed', toolName: 'Write', result: { content: [] } })
  expect(showToast).not.toHaveBeenCalled()
  activity('tab', { status: 'failed', toolName: 'Write', result: { isError: true, content: [{ type: 'text', text: 'Disk is read-only' }] } })
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', title: expect.stringContaining('Write'), message: 'Disk is read-only' }))
})

it('shows readable tool commands for foreground, background and closed-tab failures', () => {
  let activity!: (tab: string, call: any) => void
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name === 'onMcpActivity') return (callback: typeof activity) => { activity = callback; return () => {} }
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  tabs.value = [{ id: 'source', label: '#4', sessionTitle: 'Review source' }, { id: 'other', label: '#5' }] as any
  for (const active of ['source', 'other']) {
    activeTabId.value = active
    activity('source', { status: 'failed', toolName: 'Read', input: { file_path: 'README.md' }, result: 'Permission denied' })
    expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Read — README.md', message: expect.stringContaining('Permission denied') }))
    expect(vi.mocked(showToast).mock.calls.at(-1)?.[0].title).not.toContain('source')
  }
  tabs.value = []
  activity('source', { status: 'denied', toolName: 'Write', result: 'Not approved' })
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Write', message: 'Not approved' }))
})

it('shows the employee the skipped-tab count and reasons from every recovery stage', () => {
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  const frame = { kind: 'event', channel: 'workspace:snapshot-start', args: [[], 'valid-tab', {
    skipped: 4, reasons: { 'invalid session record': 2, 'duplicate ID': 1, 'Unavailable session engine': 1 },
    notices: ['Recovered sessions from last readable backup'],
  }] }
  for (let i = 0; i < 2; i++) for (const receiver of state.receivers) receiver(frame)
  expect(showToast).toHaveBeenCalledTimes(1)
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', duration: 0,
    message: expect.stringMatching(/4 tabs were not restored.*2: invalid session record.*1: duplicate ID.*1: Unavailable session engine.*backup/s) }))
})

it.each(['browser', 'desktop'] as const)('INC-2026-0077 removes only the owning permission via the %s transport', surface => {
  state.privatePort = surface === 'browser'
  const hostWindow = new EventTarget()
  const port = {
    postMessage: state.postMessage,
    getState: () => null,
    setState: () => {},
    onHostMessage: state.privatePort ? (receiver: (frame: unknown) => void) => {
      state.receivers.add(receiver)
      return () => { state.receivers.delete(receiver) }
    } : undefined,
  }
  const transport = createBridgeTransport(port, hostWindow as unknown as Window)
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: unknown[]) => void) => transport.sub(EVENT[name as keyof typeof EVENT], callback)
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  activeWidgets.value = [
    { requestId: 'pending', resolved: false, type: 'permission', data: { tabId: 'a' } },
    { requestId: 'other', resolved: false, type: 'permission', data: { tabId: 'a' } },
    { requestId: 'pending', resolved: false, type: 'permission', data: { tabId: 'b' } },
    { requestId: 'pending', resolved: false, type: 'elicitation', data: { tabId: 'a' } },
  ]
  const resolved = { kind: 'event', channel: 'permission-resolved', args: ['a', { requestId: 'pending' }] }
  const receive = () => {
    if (state.privatePort) for (const receiver of state.receivers) receiver(resolved)
    else hostWindow.dispatchEvent(new MessageEvent('message', { data: resolved }))
  }
  receive()
  receive()
  expect(activeWidgets.value.map(widget => [widget.requestId, widget.type, widget.data.tabId])).toEqual([
    ['other', 'permission', 'a'], ['pending', 'permission', 'b'], ['pending', 'elicitation', 'a'],
  ])
  for (const cleanup of state.effects.splice(0)) cleanup()
  activeWidgets.value = [{ requestId: 'pending', resolved: false, type: 'permission', data: { tabId: 'a' } }]
  receive()
  expect(activeWidgets.value).toHaveLength(1)
})

it('installs the host snapshot receiver before sync, replaces stale projection and detaches subscriptions', () => {
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  state.postMessage.mockImplementation(frame => {
    if (frame.channel === 'workspace:sync') {
      expect(state.receivers.size).toBe(3)
      for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:snapshot-start', args: [[], 'host-tab'] })
    }
  })
  activeWidgets.value = [{ requestId: 'stale', type: 'permission', resolved: false, data: { tabId: 'a' } }]
  jsonlEntriesByTab.value = new Map([['host-tab', [{ type: 'user', uuid: 'stale-row' }]]])
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  expect(state.postMessage).toHaveBeenCalledWith({ kind: 'send', channel: 'workspace:sync', args: [] })
  expect(activeTabId.value).toBe('host-tab')
  expect(activeWidgets.value.map(w => w.requestId)).toEqual(['stale'])
  for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:snapshot-end', args: [] })
  expect(activeWidgets.value).toEqual([])
  expect(jsonlEntriesByTab.value.get('host-tab') ?? []).toEqual([])
  activeWidgets.value = [{ requestId: 'answered' }, { requestId: 'still-pending' }] as typeof activeWidgets.value
  for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:question-resolved', args: ['answered'] })
  expect(activeWidgets.value.map(widget => widget.requestId)).toEqual(['still-pending'])
  for (const cleanup of state.effects.splice(0)) cleanup()
  expect(state.receivers.size).toBe(0)
})
