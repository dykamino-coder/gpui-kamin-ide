import { describe, expect, it, vi } from 'vitest'
import { loadContent } from './catalog-refresh'
import { handleServerMessage, type MessageHandlerCtx } from './server-message-handlers'
import { McpRpcError } from './transports/rpc-error'
import type { McpServerState } from './transports/context'

// A *_list_changed refetch: the newest answer wins, and a failure is visible.

function setup() {
  const state = { config: { name: 'fixture' }, status: 'connected', tools: ['old'], toolSchemas: new Map(),
    resources: [], resourceTemplates: [], prompts: [], capabilities: {} } as unknown as McpServerState
  const replies: Array<{ method: string; resolve: (value: unknown) => void; reject: (error: Error) => void }> = []
  const ctx: MessageHandlerCtx = {
    servers: new Map([['s', state]]),
    window: { isDestroyed: () => false, webContents: { send: vi.fn() } } as never,
    notifyChanged: vi.fn(),
    onToolsChanged: vi.fn(),
    rpcRequest: (_id, method) => new Promise((resolve, reject) => replies.push({ method, resolve, reject })),
  }
  const notify = (method: string) => handleServerMessage(ctx, 's', { jsonrpc: '2.0', method }, () => {})
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  return { state, ctx, replies, notify, settle }
}

describe('MCP catalog refresh', () => {
  it('an older tools/list answer arriving last does not replace the newer one', async () => {
    const { state, replies, notify, settle } = setup()
    notify('notifications/tools/list_changed')
    notify('notifications/tools/list_changed')
    expect(replies).toHaveLength(2)
    replies[1].resolve({ tools: [{ name: 'newest' }] })
    await settle()
    replies[0].resolve({ tools: [{ name: 'stale' }] })
    await settle()
    expect(state.tools).toEqual(['newest'])
  })

  it('an older prompts/list answer arriving last does not replace the newer one', async () => {
    const { state, replies, notify, settle } = setup()
    notify('notifications/prompts/list_changed')
    notify('notifications/prompts/list_changed')
    replies[1].resolve({ prompts: [{ name: 'newest' }] })
    await settle()
    replies[0].resolve({ prompts: [{ name: 'stale' }] })
    await settle()
    expect(state.prompts.map(prompt => prompt.name)).toEqual(['newest'])
  })

  it('a failed refetch is reported on the server instead of being swallowed, and cleared by the next success', async () => {
    const { state, ctx, replies, notify, settle } = setup()
    notify('notifications/tools/list_changed')
    replies[0].reject(new Error('server went away'))
    await settle()
    expect(state.warning).toMatch(/tools.*server went away/)
    expect(state.error).toBeUndefined()
    expect(ctx.notifyChanged).toHaveBeenCalled()
    notify('notifications/tools/list_changed')
    replies[1].resolve({ tools: [{ name: 'back' }] })
    await settle()
    expect(state.warning).toBeUndefined()
    expect(state.tools).toEqual(['back'])
  })

  it('a resources refetch with one half failing reports that half', async () => {
    const { state, replies, notify, settle } = setup()
    notify('notifications/resources/list_changed')
    replies.find(reply => reply.method === 'resources/list')!.resolve({ resources: [{ uri: 'file:///a' }] })
    replies.find(reply => reply.method === 'resources/templates/list')!.reject(new Error('templates broke'))
    await settle()
    expect(state.resources.map(resource => resource.uri)).toEqual(['file:///a'])
    expect(state.warning).toMatch(/templates broke/)
  })
})

describe('MCP lists read at the connect', () => {
  it('shows a list that failed and keeps the others', async () => {
    const { state, ctx, replies, settle } = setup()
    state.capabilities = { resources: {}, prompts: {} }
    const loaded = loadContent(ctx, 's', state)
    replies.find(reply => reply.method === 'resources/list')!.resolve({ resources: [{ uri: 'file:///a' }] })
    replies.find(reply => reply.method === 'resources/templates/list')!.resolve({ resourceTemplates: [] })
    replies.find(reply => reply.method === 'prompts/list')!.reject(new Error('prompts timed out'))
    await loaded
    await settle()
    expect(state.resources).toHaveLength(1)
    expect(state.warning).toMatch(/prompts \(prompts timed out\)/)
    expect(state.error).toBeUndefined()
  })

  it('takes an unknown list for an empty one', async () => {
    const { state, ctx, replies } = setup()
    state.capabilities = { resources: {} }
    const loaded = loadContent(ctx, 's', state)
    replies.find(reply => reply.method === 'resources/list')!.resolve({ resources: [{ uri: 'file:///a' }] })
    replies.find(reply => reply.method === 'resources/templates/list')!.reject(new McpRpcError({ code: -32601, message: 'no such thing' }))
    await loaded
    expect(state.resources).toHaveLength(1)
    expect(state.warning).toBeUndefined()
  })

  it('a connector switched off during the read gets neither the list nor an error', async () => {
    const { state, ctx, replies } = setup()
    state.capabilities = { prompts: {} }
    const loaded = loadContent(ctx, 's', state)
    state.status = 'disconnected'
    replies[0].reject(new Error('Server disconnected'))
    await loaded
    expect(state.warning).toBeUndefined()
  })
})
