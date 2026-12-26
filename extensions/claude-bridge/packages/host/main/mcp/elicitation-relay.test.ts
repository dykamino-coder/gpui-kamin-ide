// An MCP server this client runs asks a question during a chat's tool call:
// it goes to that chat's Bridge server when exactly one tab is calling the
// server and the server advertised the relay; otherwise it stays in the
// client's own dialog. Every question gets one reply, also when it ends early.
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { ACCEPT, FORM_REQUEST } from '@kamin/bridge-elicitation/fixtures'
import { handleServerMessage, type MessageHandlerCtx } from './server-message-handlers'
import type { McpServerState } from './transports/context'
import { trackToolCall } from './elicitation-callers'
import { relayQuestions } from '../ws/session-socket'

const bus = new EventEmitter()
vi.mock('@kaminide/host-compat', () => ({ ipcMain: bus }))

const ends: Array<() => void> = []
afterEach(() => {
  ends.splice(0).forEach(end => end())
  bus.removeAllListeners()
})

function fakeSocket(tabId: string) {
  const socket = Object.assign(new EventEmitter(), { readyState: 1, frames: [] as any[] })
  ;(socket as any).send = (frame: string) => socket.frames.push(JSON.parse(frame))
  relayQuestions(socket as unknown as WebSocket, tabId)
  const serverSays = (frame: object) => socket.emit('message', Buffer.from(JSON.stringify(frame)))
  return { socket, serverSays, requests: () => socket.frames.filter(f => f.type === 'client-elicitation:request') }
}

function server() {
  const send = vi.fn()
  const reply = vi.fn()
  const state = { config: { name: 'weather' }, tools: ['lookup'], pendingRequests: new Map() } as unknown as McpServerState
  const ctx = { servers: new Map([['s', state]]), window: { webContents: { send } } } as unknown as MessageHandlerCtx
  const ask = (id: number, params: object = { message: FORM_REQUEST.message, requestedSchema: FORM_REQUEST.requestedSchema }) =>
    handleServerMessage(ctx, 's', { method: 'elicitation/create', id, params }, reply)
  const cancel = (requestId: number) =>
    handleServerMessage(ctx, 's', { method: 'notifications/cancelled', params: { requestId } }, reply)
  const dialogs = () => send.mock.calls.filter(([channel]) => channel === 'mcp-elicitation-request')
  const resolved = () => send.mock.calls.filter(([channel]) => channel === 'mcp-elicitation-resolved').map(([, id]) => id)
  return { ask, cancel, reply, dialogs, resolved }
}

const call = (tabId: string) => { const end = trackToolCall('s', tabId); ends.push(end); return end }
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

it("relays the question of the one calling chat in the shared wire shape and replies the server's answer", async () => {
  const tab = fakeSocket('tab-1')
  tab.serverSays({ type: 'session:created', sessionId: 'a', sessionEndProtocol: 1, clientElicitation: 1 })
  call('tab-1')
  const mcp = server()
  mcp.ask(1)
  const [request] = tab.requests()
  expect(request).toEqual({ ...FORM_REQUEST, id: expect.any(String), elicitationId: undefined })
  tab.serverSays({ ...ACCEPT, id: request.id })
  tab.serverSays({ ...ACCEPT, id: request.id, content: { city: 'twice' } })
  await settled()
  expect(mcp.reply).toHaveBeenCalledExactlyOnceWith({ jsonrpc: '2.0', id: 1, result: { action: 'accept', content: { city: 'Oslo' } } })
  expect(mcp.dialogs()).toEqual([])
})

it('a server that does not advertise the relay (an older server) leaves the question to the dialog', async () => {
  const tab = fakeSocket('tab-2')
  tab.serverSays({ type: 'session:created', sessionId: 'a', sessionEndProtocol: 1 })
  call('tab-2')
  const mcp = server()
  mcp.ask(1)
  await vi.dynamicImportSettled()
  expect(tab.requests()).toEqual([])
  expect(mcp.dialogs()).toHaveLength(1)
})

it("the form of a chat whose server cannot take the question names the chat and goes with the chat's call", async () => {
  const end = call('no-socket')
  const mcp = server()
  mcp.ask(1)
  await vi.dynamicImportSettled()
  expect(mcp.dialogs()[0]![1]).toMatchObject({ tabId: 'no-socket', serverName: 'weather', message: FORM_REQUEST.message })
  end()
  await settled()
  expect(mcp.reply).toHaveBeenCalledExactlyOnceWith({ jsonrpc: '2.0', id: 1, result: { action: 'cancel' } })
  expect(mcp.resolved()).toEqual([mcp.dialogs()[0]![1].requestId])
})

it('a question that comes while another chat still waits for its answer is of the chat that does not wait', async () => {
  const [first, second] = ['waits', 'asks'].map(fakeSocket)
  for (const tab of [first!, second!]) tab.serverSays({ type: 'session:created', sessionId: 'a', clientElicitation: 1 })
  const mcp = server()
  call('waits')
  mcp.ask(1)
  call('asks')
  mcp.ask(2)
  await vi.dynamicImportSettled()
  expect([first!.requests(), second!.requests()].map(requests => requests.length)).toEqual([1, 1])
  expect(mcp.dialogs()).toEqual([])
  // The first chat has its answer: either of the two may ask now.
  first!.serverSays({ ...ACCEPT, id: first!.requests()[0].id })
  second!.serverSays({ ...ACCEPT, id: second!.requests()[0].id })
  await settled()
  mcp.ask(3)
  await vi.dynamicImportSettled()
  expect(mcp.dialogs()[0]![1]).toMatchObject({ calledFrom: ['waits', 'asks'] })
})

it('with no calling chat, or two chats calling the same server, no chat is guessed', async () => {
  const one = fakeSocket('tab-3')
  const two = fakeSocket('tab-4')
  for (const tab of [one, two]) tab.serverSays({ type: 'session:created', sessionId: 'a', clientElicitation: 1 })
  const mcp = server()
  mcp.ask(1)
  call('tab-3')
  call('tab-4')
  mcp.ask(2)
  await vi.dynamicImportSettled()
  expect([...one.requests(), ...two.requests()]).toEqual([])
  expect(mcp.dialogs().map(([, { tabId, calledFrom }]) => [tabId, calledFrom])).toEqual([[undefined, []], [undefined, ['tab-3', 'tab-4']]])
})

it("the MCP server's cancellation withdraws the relayed question on the Bridge server", async () => {
  const tab = fakeSocket('tab-5')
  tab.serverSays({ type: 'session:created', sessionId: 'a', clientElicitation: 1 })
  call('tab-5')
  const mcp = server()
  mcp.ask(7)
  mcp.cancel(7)
  await settled()
  const [request] = tab.requests()
  expect(tab.socket.frames.at(-1)).toEqual({ type: 'client-elicitation:cancel', v: 1, id: request.id })
  expect(mcp.reply).not.toHaveBeenCalled()
})

/** A server that keeps questions across a reconnect. */
const KEEPS = { clientElicitation: 1, clientElicitationReconnect: true }
const cut = (tab: ReturnType<typeof fakeSocket>) => { tab.socket.readyState = 3; tab.socket.emit('close') }

it('a reconnect of the same session keeps the question: the answer on the new socket is the reply', async () => {
  const tab = fakeSocket('tab-8')
  tab.serverSays({ type: 'session:created', sessionId: 'a', ...KEEPS })
  call('tab-8')
  const mcp = server()
  mcp.ask(4)
  const [request] = tab.requests()
  expect(request.reconnect).toBe(true)
  cut(tab)
  await settled()
  expect(mcp.reply).not.toHaveBeenCalled()
  const again = fakeSocket('tab-8')
  again.serverSays({ type: 'session:created', sessionId: 'a', ...KEEPS, reattached: true })
  again.serverSays({ ...ACCEPT, id: request.id })
  await settled()
  expect(mcp.reply).toHaveBeenCalledExactlyOnceWith({ jsonrpc: '2.0', id: 4, result: { action: 'accept', content: { city: 'Oslo' } } })
})

it('a question the MCP server cancels while the link is down is cancelled on the server after the reconnect', async () => {
  const tab = fakeSocket('tab-9')
  tab.serverSays({ type: 'session:created', sessionId: 'a', ...KEEPS })
  call('tab-9')
  const mcp = server()
  mcp.ask(5)
  const [request] = tab.requests()
  cut(tab)
  mcp.cancel(5)
  await settled()
  const again = fakeSocket('tab-9')
  again.serverSays({ type: 'session:created', sessionId: 'a', ...KEEPS, reattached: true })
  expect(again.socket.frames).toEqual([{ type: 'client-elicitation:cancel', v: 1, id: request.id }])
  expect(mcp.reply).not.toHaveBeenCalled()
})

it.each([
  ['the tool call ends', (_tab: ReturnType<typeof fakeSocket>, end: () => void) => end()],
  ['the link is cut and the tool call ends', (tab: ReturnType<typeof fakeSocket>, end: () => void) => { cut(tab); end() }],
  ['the link to a server that does not keep questions is cut', (tab: ReturnType<typeof fakeSocket>) => { tab.serverSays({ type: 'session:created', sessionId: 'a', clientElicitation: 1 }); cut(tab) }],
  ['the chat gets a new session', (tab: ReturnType<typeof fakeSocket>) => tab.serverSays({ type: 'session:created', sessionId: 'b', clientElicitation: 1 })],
  ['the link is cut and comes back on another session', (tab: ReturnType<typeof fakeSocket>) => {
    cut(tab)
    fakeSocket('tab-6').serverSays({ type: 'session:created', sessionId: 'b', ...KEEPS })
  }],
])('when %s while waiting, the MCP server gets cancel once', async (_name, end) => {
  const tab = fakeSocket('tab-6')
  tab.serverSays({ type: 'session:created', sessionId: 'a', ...KEEPS })
  const ended = call('tab-6')
  const mcp = server()
  mcp.ask(3)
  end(tab, ended)
  tab.serverSays({ ...ACCEPT, id: tab.requests()[0].id })
  await settled()
  expect(mcp.reply).toHaveBeenCalledExactlyOnceWith({ jsonrpc: '2.0', id: 3, result: { action: 'cancel' } })
})

it('a URL question carries its link; a question the contract refuses stays in the dialog', async () => {
  const tab = fakeSocket('tab-7')
  tab.serverSays({ type: 'session:created', sessionId: 'a', clientElicitation: 1 })
  call('tab-7')
  const mcp = server()
  mcp.ask(1, { mode: 'url', message: 'Sign in', url: 'https://example.test/in', elicitationId: 'e-1' })
  mcp.ask(2, { mode: 'url', message: 'Open', url: 'file:///etc/hosts' })
  await vi.dynamicImportSettled()
  expect(tab.requests()).toEqual([expect.objectContaining({ mode: 'url', url: 'https://example.test/in', elicitationId: 'e-1' })])
  expect(mcp.dialogs()).toHaveLength(1)
})
