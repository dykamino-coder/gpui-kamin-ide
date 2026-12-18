import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RECONNECT_BASE_MS } from '@kamin/bridge-client/transport/policy'
import { WIRE, agreeWire } from '@kamin/bridge-client/transport/wire-versions'
import { createBrowserSocket } from './browser-socket'

// Retries follow the one reconnect policy of every Bridge client (first retry after RECONNECT_BASE_MS).

class FakeSocket {
  readyState: WebSocket['readyState'] = 0
  bufferedAmount = 0
  onopen: WebSocket['onopen'] = null
  onclose: WebSocket['onclose'] = null
  onmessage: WebSocket['onmessage'] = null
  onerror: WebSocket['onerror'] = null
  sent: string[] = []
  close = vi.fn((_code?: number, _reason?: string) => { this.readyState = 3 })
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void { this.sent.push(String(data)) }
  open(): void { this.readyState = 1; this.onopen?.call(this as unknown as WebSocket, {} as Event) }
  ended(code = 1006): void { this.readyState = 3; this.onclose?.call(this as unknown as WebSocket, { code } as CloseEvent) }
  receive(data: unknown): void { this.onmessage?.call(this as unknown as WebSocket, { data } as MessageEvent) }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
function fixture() {
  const sockets: FakeSocket[] = []
  const states: string[] = []
  const received: unknown[] = []
  const disconnected = vi.fn()
  const api = createBrowserSocket({ url: 'ws://127.0.0.1:3460/bridge',
    createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s },
    onState: state => states.push(state) })
  api.onHostMessage!(frame => received.push(frame))
  api.onDisconnect!(disconnected)
  api.connect()
  return { api, sockets, states, received, disconnected }
}
it('sends only on an open socket, forwards trusted frames and keeps state in memory', () => {
  const { api, sockets, received } = fixture()
  expect(() => api.postMessage({ kind: 'send' })).toThrow('not sent')
  api.postMessage({ kind: 'invoke-diagnostic' })
  api.postMessage({ kind: 'send', channel: 'diag:renderer-sample', args: [] })
  sockets[0].open()
  api.postMessage({ kind: 'send', channel: 'test', args: [1] })
  // The connection's first command names the page's workspace wire.
  expect(sockets[0].sent.map(value => JSON.parse(value))).toEqual([{ kind: 'send', channel: 'test', args: [1], wire: WIRE.workspace }])
  sockets[0].receive(JSON.stringify({ kind: 'event', channel: 'tab:updated', args: [] }))
  expect(received).toEqual([{ kind: 'event', channel: 'tab:updated', args: [] }])
  api.setState({ ls: { theme: 'dark' } })
  expect(api.getState()).toEqual({ ls: { theme: 'dark' } })
  api.dispose()
  expect(vi.getTimerCount()).toBe(0)
})
it('reconnects without replaying a mutation and ignores messages from an old socket', () => {
  const { api, sockets, received, disconnected } = fixture()
  sockets[0].open()
  api.postMessage({ kind: 'invoke', channel: 'file-viewer:write', args: ['a', 'bytes'] })
  sockets[0].ended()
  expect(disconnected).toHaveBeenCalledTimes(1)
  expect(() => api.postMessage({ kind: 'send', channel: 'new-mutation' })).toThrow('not sent')
  vi.advanceTimersByTime(RECONNECT_BASE_MS)
  sockets[1].open()
  expect(sockets[1].sent).toEqual([])
  expect(received).toEqual([{ kind: 'event', channel: 'bridge:reconnected', args: [] }])
  sockets[0].receive('{"kind":"event","channel":"forged"}')
  expect(received).toHaveLength(1)
  api.dispose()
})
it.each([4001, 4002, 4008])('does not retry terminal close %i', code => {
  const { api, sockets, states } = fixture()
  sockets[0].open()
  sockets[0].ended(code)
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(1)
  expect(states.at(-1)).toBe(code === 4001 ? 'authentication-required' : 'closed')
  api.dispose()
})
it.each(['{', '{"kind":"invoke-reply","id":-1,"ok":true}', '{"kind":"event","channel":1}', new Blob(['binary'])])('closes invalid host frames', frame => {
  const { api, sockets, received } = fixture()
  sockets[0].open()
  sockets[0].receive(frame)
  expect(sockets[0].close).toHaveBeenCalledWith(4002, 'Invalid host frame')
  expect(received).toEqual([])
  api.dispose()
})
it('bounds frame bytes and output buffering before sending', () => {
  const { api, sockets } = fixture()
  sockets[0].open()
  expect(() => api.postMessage('x'.repeat(16 * 1024 * 1024))).toThrow('output limit')
  sockets[0].bufferedAmount = 32 * 1024 * 1024
  expect(() => api.postMessage({ kind: 'send' })).toThrow('output limit')
  expect(sockets[0].sent).toEqual([])
  sockets[0].receive('x'.repeat(16 * 1024 * 1024 + 1))
  expect(sockets[0].close).toHaveBeenCalledWith(4002, 'Invalid host frame')
  api.dispose()
})
it('owns stalled connections, bounded backoff, and all timers on disposal', () => {
  const { api, sockets } = fixture()
  vi.advanceTimersByTime(10_000)
  expect(sockets[0].close).toHaveBeenCalled()
  vi.advanceTimersByTime(RECONNECT_BASE_MS)
  expect(sockets).toHaveLength(2)
  api.dispose()
  sockets[1].ended()
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})
it('rejects credential-bearing or non-protocol URLs', () => {
  for (const url of ['ws://u:p@localhost/bridge', 'ws://localhost/bridge?token=secret', 'https://localhost/bridge', 'ws://localhost/other']) {
    expect(() => createBrowserSocket({ url })).toThrow('Invalid workspace socket URL')
  }
})
it('handles the console send on this page and retires its owner without socket traffic', async () => {
  vi.resetModules()
  const { api, sockets } = fixture()
  const { installBrowserApi, onBrowserConsoleRequest } = await import('../lib/webview-api')
  installBrowserApi(api)
  const { snd } = await import('../lib/bridge-transport')
  sockets[0].open()
  const stale = vi.fn(), current = vi.fn()
  const off = onBrowserConsoleRequest(stale)
  const close = onBrowserConsoleRequest(current)
  off()
  for (const id of [undefined, '', 1, 'active']) snd('bridge:open-console', id)
  close()
  snd('bridge:open-console', 'later')
  expect(stale).not.toHaveBeenCalled()
  expect(current.mock.calls).toEqual([['active']])
  expect(sockets[0].sent).toEqual([])
  snd('tab:switch', 'next')
  expect(sockets[0].sent.map(row => JSON.parse(row))).toEqual([{ kind: 'send', channel: 'tab:switch', args: ['next'], wire: WIRE.workspace }])
  api.dispose()
})

it('settles pending invokes only through the private socket path and rejects lost calls', async () => {
  vi.resetModules()
  const listeners = new Map<string, (event: unknown) => void>()
  vi.stubGlobal('window', { addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener) })
  const { api, sockets } = fixture()
  const { installBrowserApi } = await import('../lib/webview-api')
  installBrowserApi(api)
  const { inv } = await import('../lib/bridge-transport')
  expect(listeners.has('message')).toBe(false)
  sockets[0].open()
  const call = inv('file-viewer:write', '/workspace/a', 'bytes')
  const request = JSON.parse(sockets[0].sent[0])
  let settled = false
  void call.then(() => { settled = true }, () => { settled = true })
  sockets[0].receive(JSON.stringify({ kind: 'invoke-reply', id: request.id, generation: 'old-document', ok: true }))
  await Promise.resolve()
  expect(settled).toBe(false)
  sockets[0].receive(JSON.stringify({ kind: 'invoke-reply', id: request.id, generation: request.generation, ok: true, result: 'saved' }))
  expect(await call).toBe('saved')
  const lost = inv('tab:send-message', 'once')
  const rejection = expect(lost).rejects.toThrow('outcome may be unknown')
  sockets[0].ended()
  await rejection
  vi.advanceTimersByTime(RECONNECT_BASE_MS)
  sockets[1].open()
  expect(sockets[1].sent).toEqual([])
  api.dispose()
})

it('retains only an opaque host file-view identity and adds it to read-only sync, never replays writes', () => {
  const sockets: FakeSocket[] = []
  let id: string | undefined
  const api = createBrowserSocket({ url: 'ws://127.0.0.1:3460/bridge',
    fileViewIdentity: { get: () => id, set: value => { id = value } },
    createSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket } })
  api.connect(); sockets[0].open()
  api.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })
  sockets[0].receive(JSON.stringify({ kind: 'event', channel: 'workspace:files-state', args: [{ id: 'host-opaque-id', files: ['/workspace/a'] }] }))
  expect(id).toBe('host-opaque-id')
  api.postMessage({ kind: 'send', channel: 'workspace:file-panel', args: [{ version: 1 }] })
  expect(JSON.parse(sockets[0].sent.at(-1)!)).toEqual({ kind: 'send', channel: 'workspace:file-panel',
    args: [{ version: 1 }], fileViewId: 'host-opaque-id' })
  api.postMessage({ kind: 'invoke', channel: 'file-viewer:write', args: ['/workspace/a', 'once'] })
  sockets[0].ended(); vi.advanceTimersByTime(RECONNECT_BASE_MS); sockets[1].open()
  expect(sockets[1].sent).toEqual([])
  api.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })
  expect(sockets[1].sent.map(text => JSON.parse(text))).toEqual([
    { kind: 'send', channel: 'workspace:sync', args: [{ fileViewId: 'host-opaque-id' }], wire: WIRE.workspace },
  ])
  expect(sockets[0].sent.filter(text => text.includes('file-viewer:write'))).toHaveLength(1)
  api.dispose()
})

it('a page kept in the back/forward cache suspends the same transport and resumes it on return (W31)', () => {
  const { api, sockets, states, received, disconnected } = fixture()
  sockets[0].open()
  api.suspend()
  expect(sockets[0].close).toHaveBeenCalled()
  expect(disconnected).toHaveBeenCalledTimes(1)
  // A hidden page does not reconnect behind the user's back.
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(1)
  api.resume()
  expect(sockets).toHaveLength(2)
  sockets[1].open()
  expect(states.at(-1)).toBe('connected')
  // The same subscriptions are told to reconcile what changed while away.
  expect(received).toContainEqual({ kind: 'event', channel: 'bridge:reconnected', args: [] })
  api.postMessage({ kind: 'send', channel: 'test', args: [] })
  expect(sockets[1].sent).toHaveLength(1)
  api.dispose()
})
it('joins large replies before dispatch and validates the reconstructed frame', () => {
  const { api, sockets, received } = fixture()
  const socket = sockets[0]
  socket.open()
  const part = (index: number, data: string) =>
    socket.receive(JSON.stringify({ kind: 'part', key: 'reply', count: 2, index, data }))
  part(0, '{"kind":"event",')
  expect(received).toEqual([])
  part(1, '"channel":"chat"}')
  expect(received).toEqual([{ kind: 'event', channel: 'chat' }])
  expect(socket.close).not.toHaveBeenCalled()
  part(0, '{"kind":"event",')
  part(1, '"channel":0}')
  expect(socket.close).toHaveBeenCalledWith(4002, 'Invalid host frame')
  expect(received).toHaveLength(1)
  api.dispose()
})

it('applies byte limits at the exact UTF-8 boundary even for mixed strings', () => {
  const { api, sockets } = fixture()
  const socket = sockets[0]
  socket.open()
  for (const value of ['abc', 'Привет', '東京', '🚀', 'a🚀б']) {
    socket.bufferedAmount = 32 * 1024 * 1024 - new TextEncoder().encode(JSON.stringify(value)).length
    api.postMessage(value)
    socket.bufferedAmount++
    expect(() => api.postMessage(value)).toThrow('output limit')
  }
  expect(socket.sent).toHaveLength(5)
  api.dispose()
})

it('drops the partial reply and isolates failing listeners across a reconnect', () => {
  const { api, sockets, received } = fixture()
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    api.onDisconnect(() => { throw new Error('disconnect') })
    api.onHostMessage(() => { throw new Error('reconnect') })
    const listener = vi.fn()
    api.onHostMessage(listener)
    sockets[0].open()
    const part = (index: number, data: string) => JSON.stringify({ kind: 'part', key: 'k', count: 2, index, data })
    sockets[0].receive(part(0, '{"kind":"event",'))
    sockets[0].ended()
    expect(sockets[0].onmessage).toBeNull()
    vi.advanceTimersByTime(RECONNECT_BASE_MS)
    sockets[1].open()
    sockets[1].receive(part(1, '"channel":"old"}'))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(received).toEqual([{ kind: 'event', channel: 'bridge:reconnected', args: [] }])
    expect(report).toHaveBeenCalledTimes(2)
  } finally {
    api.dispose()
    report.mockRestore()
  }
})

it('does not schedule another connection when a disconnect listener disposes the client', () => {
  const { api, sockets } = fixture()
  api.onDisconnect(() => api.dispose())
  sockets[0].open()
  sockets[0].ended()
  expect(vi.getTimerCount()).toBe(0)
})

it('names its workspace wire once per connection and keeps a 1.0.182 host that never answers', () => {
  const { api, sockets, states } = fixture()
  sockets[0].open()
  api.postMessage({ kind: 'send', channel: 'a', args: [] })
  api.postMessage({ kind: 'send', channel: 'b', args: [] })
  sockets[0].receive(JSON.stringify({ kind: 'event', channel: 'workspace:wire', args: [WIRE.workspace] }))
  expect(sockets[0].sent.map(text => JSON.parse(text).wire)).toEqual([WIRE.workspace, undefined])
  sockets[0].ended(); vi.advanceTimersByTime(RECONNECT_BASE_MS); sockets[1].open()
  api.postMessage({ kind: 'send', channel: 'c', args: [] })
  expect(JSON.parse(sockets[1].sent[0]).wire).toBe(WIRE.workspace)
  expect(states.at(-1)).toBe('connected')
  api.dispose()
})

it.each([
  ['answers with a wire this page does not speak', { kind: 'event', channel: 'workspace:wire', args: [WIRE.workspace + 1] }],
  ['refuses the page wire', { kind: 'event', channel: 'workspace:wire-refused', args: [(agreeWire('workspace', 0) as { refusal: unknown }).refusal] }],
])('stops for good with a readable refusal when the host %s', (_case, frame) => {
  const refused = vi.fn()
  const sockets: FakeSocket[] = []
  const states: string[] = []
  const api = createBrowserSocket({ url: 'ws://127.0.0.1:3460/bridge', onState: state => states.push(state), onWireRefused: refused,
    createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s } })
  api.connect(); sockets[0].open()
  api.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })
  sockets[0].receive(JSON.stringify(frame))
  expect(sockets[0].close).toHaveBeenCalledWith(4002, 'Workspace wire refused')
  expect(states.at(-1)).toBe('closed')
  expect(refused.mock.calls[0][0]).toMatchObject({ kind: 'wire-refused', channel: 'workspace' })
  expect(refused.mock.calls[0][0].message).toMatch(/workspace wire .* Update the older side/)
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(1)
  api.dispose()
})
