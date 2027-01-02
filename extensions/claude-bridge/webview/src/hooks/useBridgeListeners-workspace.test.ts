import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { NotSentError } from '@kamin/bridge-browser-client/not-sent'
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
import { activeWidgets, cardTab } from '../signals/widgets'
import { activeTabId, tabs } from '../signals/tabs'
import { applyStreamingEntry, forgetJsonlTab, jsonlEntriesByTab } from '../signals/jsonl'
import { showToast } from '../signals/toasts'
import { chatInView } from '../signals/chat-in-view'
import { elicitationCard, permissionCard } from '../signals/question-cards.test-support'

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

// contracts attention.ts: a failed or denied tool call is a step of its turn,
// shown in the turn's fold; it notifies no one, on any engine.
it.each(['claude', 'codex', 'antigravity'])('%s: a failed or denied tool call raises no toast', engine => {
  let activity: ((tab: string, call: any) => void) | undefined
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name === 'onMcpActivity') return (callback: NonNullable<typeof activity>) => { activity = callback; return () => {} }
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  tabs.value = [{ id: 'tab', label: '#1', engine }] as any
  activeTabId.value = 'tab'
  activity?.('tab', { status: 'failed', toolName: 'PowerShell', input: { command: 'Get-Item x' }, result: { isError: true, content: [{ type: 'text', text: 'Exit code 1' }] } })
  activity?.('tab', { status: 'denied', toolName: 'Write', result: 'Not approved' })
  expect(showToast).not.toHaveBeenCalled()
})

it('shows the employee the skipped-tab count and reasons from every recovery stage', () => {
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  const frame = { kind: 'event', channel: 'workspace:snapshot-start', args: [[], 'valid-tab', {
    skipped: 9, reasons: { 'invalid session record': 2, 'duplicate ID': 1,
      "ENOENT: no such file or directory, lstat '/w/a'": 3, "ENOENT: no such file or directory, lstat '/w/b'": 1,
      "ENOENT: no such file or directory, lstat 'C:\\\\w\\\\c'": 1, "ENOENT: no such file or directory, lstat '/w/d'": 1 },
    notices: ['Recovered sessions from last readable backup'],
  }] }
  for (let i = 0; i < 2; i++) for (const one of [frame, { kind: 'event', channel: 'workspace:snapshot-end', args: [] }]) for (const receiver of state.receivers) receiver(one)
  expect(showToast).toHaveBeenCalledTimes(1)
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', duration: 0,
    message: ['6 chats: the folder no longer exists (a, b, c and 1 more)', '2 chats: invalid session record', '1 chat: duplicate ID',
      'Recovered sessions from last readable backup'].join('\n') }))
})

it.each([
  ['is on the screen', 'moved', true, undefined],
  ['is in another chat', 'other', true, '1 chat: the folder no longer exists (shop)\nAn unsent draft is now in a new chat (#2 projects)'],
  ['is under another panel', 'moved', false, '1 chat: the folder no longer exists (shop)\nAn unsent draft is now in a new chat (#2 projects)'],
] as const)('a kept draft that %s is told of once', (_, active, inView, message) => {
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  const send = (channel: string, ...args: unknown[]) => { for (const receiver of state.receivers) receiver({ kind: 'event', channel, args }) }
  const reason = "ENOENT: no such file or directory, lstat '/w/shop'"
  const report = { skipped: 1, reasons: { [reason]: 1 }, drafts: { moved: reason }, notices: [] }
  chatInView.value = inView
  // The drafts are found while the page is already here: the report comes after its snapshot.
  send('workspace:snapshot-start', [], active, undefined)
  tabs.value = [{ id: 'moved', label: '#2', folderName: 'projects' }, { id: 'other', label: '#1' }] as never
  send('workspace:snapshot-end')
  expect(showToast).not.toHaveBeenCalled()
  send('workspace:recovery', report)
  // The same report once more, when the person has gone to another chat.
  send('workspace:snapshot-start', [], 'other', report)
  send('workspace:snapshot-end')
  expect(vi.mocked(showToast).mock.calls.map(([toast]) => toast.message)).toEqual(message ? [message] : [])
  chatInView.value = true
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
    { requestId: 'pending', resolved: false, type: 'permission', data: permissionCard('a', 'pending') },
    { requestId: 'other', resolved: false, type: 'permission', data: permissionCard('a', 'other') },
    { requestId: 'pending', resolved: false, type: 'permission', data: permissionCard('b', 'pending') },
    { requestId: 'pending', resolved: false, type: 'elicitation', data: elicitationCard('a', 'pending') },
  ]
  const resolved = { kind: 'event', channel: 'permission-resolved', args: ['a', { requestId: 'pending' }] }
  const receive = () => {
    if (state.privatePort) for (const receiver of state.receivers) receiver(resolved)
    else hostWindow.dispatchEvent(new MessageEvent('message', { data: resolved }))
  }
  receive()
  receive()
  expect(activeWidgets.value.map(widget => [widget.requestId, widget.type, cardTab(widget)])).toEqual([
    ['other', 'permission', 'a'], ['pending', 'permission', 'b'], ['pending', 'elicitation', 'a'],
  ])
  for (const cleanup of state.effects.splice(0)) cleanup()
  activeWidgets.value = [{ requestId: 'pending', resolved: false, type: 'permission', data: permissionCard('a', 'pending') }]
  receive()
  expect(activeWidgets.value).toHaveLength(1)
})

it('a snapshot after a lost socket asks again for the consoles the page draws', async () => {
  const { terminalRegistry } = await import('../signals/terminal-registry')
  const { noteConsoleWhole } = await import('../signals/terminal-cold')
  const attachConsole = vi.fn()
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name === 'attachConsole') return attachConsole
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  terminalRegistry.set('drawn', {} as never)
  noteConsoleWhole('drawn')
  try {
    for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:snapshot-start', args: [[], 'drawn'] })
    expect(attachConsole.mock.calls).toEqual([['drawn']])
  } finally { terminalRegistry.delete('drawn') }
})

// A chat whose own connection came back makes the page ask for a snapshot. The
// snapshot wiped the rows it was about to send: the loading cover came up over them.
it('a snapshot of the chat on the screen takes the place of its rows in one step', () => {
  vi.useFakeTimers()
  const send = (channel: string, ...args: unknown[]) => { for (const receiver of [...state.receivers]) receiver({ kind: 'event', channel, args }) }
  const transport = createBridgeTransport({ postMessage: state.postMessage, getState: () => null, setState: () => {},
    onHostMessage: (receiver: (frame: unknown) => void) => { state.receivers.add(receiver); return () => { state.receivers.delete(receiver) } } }, new EventTarget() as unknown as Window)
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: unknown[]) => void) => transport.sub(EVENT[name as keyof typeof EVENT], callback)
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  const row = (uuid: string) => ({ type: 'user', uuid, message: { role: 'user', content: uuid } })
  const answer = (id: string, text: string) => ({ type: 'assistant', uuid: `stub-${id}`, __streaming: true, message: { id, role: 'assistant', content: [{ type: 'text', text }] } }) as never
  const held = () => (jsonlEntriesByTab.peek().get('shown') ?? []).map(entry => entry.uuid).join(' ')
  const seen: string[] = []
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  activeTabId.value = 'shown'
  send('jsonl-entries', 'shown', [row('one'), row('two')])
  applyStreamingEntry('shown', answer('gone', 'an answer that ended meanwhile'))
  applyStreamingEntry('shown', answer('live', 'an answer'))
  vi.advanceTimersByTime(1_000)
  const stop = jsonlEntriesByTab.subscribe(() => seen.push(held()))
  try {
    seen.length = 0
    send('workspace:snapshot-start', [], 'shown')
    send('jsonl-status', 'shown', { status: 'watching', replayComplete: false })
    send('jsonl-entries', 'shown', [row('two')])
    applyStreamingEntry('shown', answer('live', 'an answer that goes on'))
    send('jsonl-entries', 'shown', [row('three')])
    expect(held()).toBe('one two stub-gone stub-live')
    send('jsonl-status', 'shown', { status: 'watching', replayComplete: true })
    send('workspace:snapshot-end')
    expect(held(), 'the host sends the end of the chat: the row before it stays').toBe('one two three stub-live')
    expect(seen.filter(rows => !rows.includes('two')), 'no moment without the rows').toEqual([])

    vi.advanceTimersByTime(1_000)
    // The host is new and still waits for the server: it has no rows, and the page has.
    send('workspace:snapshot-start', [], 'shown')
    send('jsonl-status', 'shown', { status: 'watching', replayComplete: false })
    send('workspace:snapshot-end')
    vi.advanceTimersByTime(10_000)
    expect(held()).toContain('one two three')
    send('jsonl-entries', 'shown', [row('two'), row('three'), row('four')])
    expect(held()).toBe('one two three four')

    vi.advanceTimersByTime(1_000)
    // More was written meanwhile than the host sends: nothing joins the held rows to it.
    send('workspace:snapshot-start', [], 'shown')
    send('jsonl-status', 'shown', { status: 'watching', replayComplete: false })
    send('jsonl-entries', 'shown', [row('nine'), row('ten')])
    send('jsonl-status', 'shown', { status: 'watching', replayComplete: true })
    send('workspace:snapshot-end')
    expect(held()).toBe('nine ten')
  } finally { stop(); forgetJsonlTab('shown'); vi.useRealTimers() }
})

it('installs the host snapshot receiver before sync, replaces stale projection and detaches subscriptions', () => {
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  state.postMessage.mockImplementation(frame => {
    if (frame.channel === 'workspace:sync') {
      expect(state.receivers.size).toBe(2)
      for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:snapshot-start', args: [[], 'host-tab'] })
    }
  })
  activeWidgets.value = [{ requestId: 'stale', type: 'permission', resolved: false, data: permissionCard('a', 'stale') }]
  jsonlEntriesByTab.value = new Map([['host-tab', [{ type: 'user', uuid: 'stale-row' }]]])
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  expect(state.postMessage).toHaveBeenCalledWith({ kind: 'send', channel: 'workspace:sync', args: [] })
  expect(activeTabId.value).toBe('host-tab')
  expect(activeWidgets.value.map(w => w.requestId)).toEqual(['stale'])
  for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:snapshot-end', args: [] })
  expect(activeWidgets.value).toEqual([])
  expect(jsonlEntriesByTab.value.get('host-tab') ?? []).toEqual([])
  activeWidgets.value = ['answered', 'still-pending'].map(requestId => ({ requestId, type: 'permission', resolved: false, data: permissionCard('a', requestId) }))
  for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:question-resolved', args: ['answered'] })
  expect(activeWidgets.value.map(widget => widget.requestId)).toEqual(['still-pending'])
  for (const cleanup of state.effects.splice(0)) cleanup()
  expect(state.receivers.size).toBe(0)
})

it('a page whose link is lost as it starts to listen keeps one set of listeners and asks again', () => {
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return () => () => {}
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  const listen = () => useBridgeListeners(bridge, { current: new Map() }, { value: false })
  const asked = () => state.postMessage.mock.calls.filter(([frame]) => frame.channel === 'workspace:sync').length
  state.postMessage.mockImplementationOnce(() => { throw new NotSentError('disconnected') })
  expect(listen).not.toThrow()
  const held = state.receivers.size
  // The link is back: the effect runs again (reconnectNonce).
  for (const cleanup of state.effects.splice(0)) cleanup()
  expect(state.receivers.size).toBe(0)
  listen()
  expect(state.receivers.size).toBe(held)
  expect(asked()).toBe(2)
})
