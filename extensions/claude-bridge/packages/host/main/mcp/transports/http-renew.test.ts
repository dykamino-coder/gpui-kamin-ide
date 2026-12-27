import { afterEach, expect, it, vi } from 'vitest'
import type { McpServerState, TransportContext } from './context'
import { callHttpTool, connectHttp } from './http'

afterEach(() => { vi.unstubAllGlobals() })

it('renews one expired session for two calls and returns both results', async () => {
  const state = {
    config: { type: 'http', url: 'http://fixture.invalid', name: 'test' },
    tools: [], toolSchemas: new Map(), nextRequestId: 1, pendingRequests: new Map(),
  } as unknown as McpServerState
  const ctx = {
    servers: new Map([['s', state]]), appendLog() {}, buildHttpHeaders: async () => ({}),
  } as unknown as TransportContext
  const expired: Array<() => void> = []
  const delivered: number[] = []
  let starts = 0
  vi.stubGlobal('fetch', async (_url: string, request: RequestInit) => {
    const { method, id, params } = JSON.parse(String(request.body))
    const reply = (result: object, headers?: Record<string, string>) => Response.json({ id, result }, { headers })
    if (method === 'server/discover') return new Response(null, { status: 400 })
    if (method === 'initialize') {
      starts++
      return reply({ protocolVersion: '2025-11-25', capabilities: {} }, { 'Mcp-Session-Id': 's' + starts })
    }
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [{ name: 'echo' }] })
    const session = new Headers(request.headers).get('mcp-session-id')
    if (session === 's1') {
      return new Promise<Response>(resolve => {
        expired.push(() => resolve(new Response(null, { status: 404 })))
        if (expired.length === 2) for (const fail of expired) fail()
      })
    }
    if (session !== 's2') throw new Error('unexpected session')
    delivered.push(params.arguments.n)
    return reply({ content: [{ type: 'text', text: String(params.arguments.n) }] })
  })
  await connectHttp(ctx, 's')
  const calls = [1, 2].map(n => callHttpTool(ctx, 's', 'echo', { n }))
  expect(await Promise.allSettled(calls)).toMatchObject([1, 2].map(n => ({
    status: 'fulfilled', value: { content: [{ text: String(n) }] },
  })))
  expect(starts).toBe(2)
  expect(delivered.sort()).toEqual([1, 2])
})
