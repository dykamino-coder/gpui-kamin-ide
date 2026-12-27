import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { MCP_CLIENT_STATELESS_OFFER } from '@kamin/bridge-contracts/mcp-revisions'
import { handleServerMessage, type MessageHandlerCtx } from '../server-message-handlers'
import { rejectPendingMcpRequests } from './request-deadline'
import { statelessRounds, type McpBody } from './stateless'
import type { McpServerState, TransportContext } from './context'

const bus = new EventEmitter()
vi.mock('@kaminide/host-compat', () => ({ ipcMain: bus }))
afterEach(() => { bus.removeAllListeners() })

function fixture() {
  const state = {
    config: { name: 'fixture' }, pendingRequests: new Map(),
    protocolVersion: MCP_CLIENT_STATELESS_OFFER, nextRequestId: 1,
  } as unknown as McpServerState
  const send = vi.fn()
  const servers = new Map([['s', state]])
  const host = { servers, window: { webContents: { send } } } as unknown as MessageHandlerCtx
  const cancel = new AbortController()
  const ctx = {
    servers, shutdownSignal: cancel.signal,
    handleServerMessage: (id, msg, reply, signal) => handleServerMessage(host, id, msg, reply, signal),
  } as TransportContext
  const ask = () => statelessRounds(ctx, state, {
    method: 'tools/call', id: state.nextRequestId++, params: { name: 'lookup' },
  }, async (body: McpBody) => {
    const answers = (body.params as Record<string, unknown>).inputResponses
    if (answers) return { result: answers }
    const form = { method: 'elicitation/create', params: { message: 'Name?' } }
    return { result: { resultType: 'input_required', inputRequests: { who: form } } }
  })
  const forms = () => send.mock.calls.filter(([name]) => name === 'mcp-elicitation-request').map(([, form]) => form)
  return { ask, forms, state, cancel }
}

it('keeps identical input keys local to each simultaneous call', async () => {
  const { ask, forms, state, cancel } = fixture()
  const calls = Promise.allSettled([ask(), ask()])
  try {
    await vi.dynamicImportSettled()
    expect(forms()).toHaveLength(2)
    for (const index of [1, 0]) {
      bus.emit('mcp-elicitation-response:' + forms()[index].requestId, {}, { action: 'accept', content: { index } })
    }
    expect(await calls).toMatchObject([0, 1].map(index => ({
      status: 'fulfilled', value: { result: { who: { content: { index } } } },
    })))
    expect(state.pendingRequests.size).toBe(0)
  } finally {
    cancel.abort()
  }
})

it('settles the input round when its connector stops', async () => {
  const { ask, forms, state, cancel } = fixture()
  const done = vi.fn()
  const settled = ask().then(() => done('resent'), () => done('stopped'))
  try {
    await vi.dynamicImportSettled()
    expect(forms()).toHaveLength(1)
    rejectPendingMcpRequests(state, new Error('Server disconnected'))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(done).toHaveBeenCalledWith('stopped')
    expect(state.elicitations?.size).toBe(0)
  } finally {
    cancel.abort()
    await settled
  }
})
