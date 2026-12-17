import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { handleServerMessage, type MessageHandlerCtx } from './server-message-handlers'
import { rejectPendingMcpRequests } from './transports/request-deadline'
import type { McpServerState } from './transports/context'

const bus = new EventEmitter()
vi.mock('@kaminide/host-compat', () => ({ ipcMain: bus }))
afterEach(() => {
  bus.removeAllListeners()
  vi.useRealTimers()
})

function setup() {
  vi.useFakeTimers()
  const send = vi.fn()
  const reply = vi.fn()
  const state = { config: { name: 'test' }, pendingRequests: new Map() } as McpServerState
  const ctx = { servers: new Map([['s', state]]), window: { webContents: { send } } } as unknown as MessageHandlerCtx
  const ask = (id: number | string, signal?: AbortSignal) =>
    handleServerMessage(ctx, 's', { method: 'elicitation/create', id }, reply, signal)
  const close = () => rejectPendingMcpRequests(state, new Error('closed'))
  const cancel = (requestId: number) =>
    handleServerMessage(ctx, 's', { method: 'notifications/cancelled', params: { requestId } }, reply)
  return { ask, close, cancel, reply, send }
}

it('drops requests closed before IPC loads', async () => {
  const { ask, close, reply, send } = setup()
  ask(1)
  close()
  await vi.dynamicImportSettled()
  expect(send).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
  expect(bus.eventNames()).toEqual([])
})

it('isolates reused and typed IDs, stream termination and disconnect', async () => {
  const { ask, close, cancel, reply, send } = setup()
  const stream = new AbortController()
  ask(1)
  ask(1)
  ask('1', stream.signal)
  ask(2)
  await vi.dynamicImportSettled()
  expect(bus.eventNames()).toHaveLength(3)
  cancel(1)
  expect(bus.eventNames()).toHaveLength(2)
  stream.abort()
  expect(bus.eventNames()).toHaveLength(1)
  close()
  expect(bus.eventNames()).toEqual([])
  await vi.runAllTimersAsync()
  expect(send.mock.calls.filter(([channel]) => channel.endsWith('resolved'))).toHaveLength(3)
  expect(reply).not.toHaveBeenCalled()
})

it('cleans up even when the renderer answers during send', async () => {
  const { ask, reply, send } = setup()
  send.mockImplementationOnce((_, { requestId }) => {
    bus.emit('mcp-elicitation-response:' + requestId, {}, { action: 'cancel' })
  })
  ask(0)
  await vi.dynamicImportSettled()
  expect(vi.getTimerCount()).toBe(0)
  expect(bus.eventNames()).toEqual([])
  expect(reply).toHaveBeenCalledExactlyOnceWith({ id: 0, jsonrpc: '2.0', result: { action: 'cancel' } })
})
