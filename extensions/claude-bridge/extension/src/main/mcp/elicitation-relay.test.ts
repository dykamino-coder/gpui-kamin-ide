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
import { trackToolCall } from '@kamin/bridge-host/main/mcp/elicitation-callers'
import { relayQuestions } from '@kamin/bridge-host/main/ws/session-socket'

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
  return { ask, cancel, reply, dialogs }
}

const call = (tabId: string) => { const end = trackToolCall('lookup', tabId); ends.push(end); return end }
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
  expect(mcp.dialogs()).toHaveLength(2)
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

it.each([
  ['the tool call ends', (tab: ReturnType<typeof fakeSocket>, end: () => void) => end()],
  ['the socket closes', (tab: ReturnType<typeof fakeSocket>) => { tab.socket.readyState = 3; tab.socket.emit('close') }],
  ['the chat gets a new session', (tab: ReturnType<typeof fakeSocket>) => tab.serverSays({ type: 'session:created', sessionId: 'b', clientElicitation: 1 })],
])('when %s while waiting, the MCP server gets cancel once', async (_name, end) => {
  const tab = fakeSocket('tab-6')
  tab.serverSays({ type: 'session:created', sessionId: 'a', clientElicitation: 1 })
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
