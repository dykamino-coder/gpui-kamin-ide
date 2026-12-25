// Real HTTP/SSE and pending-call lifecycle, with the socket replaced at sendToClient.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'

const mock = vi.hoisted(() => ({ session: {} as PtySession, send: vi.fn() }))
vi.mock('./session-manager', () => ({
  getSession: () => mock.session,
  sendMcpCall: (...args: Parameters<typeof import('./session-core').sendMcpCall>) => {
    const [, tool, input, signal, id, onProgress] = args
    return sendMcpCall(mock.session, tool, input, signal, id, onProgress)
  },
}))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: mock.send, WS_SEND_MAX_BUFFER: 16777216 }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

import { handleMcpRequest } from './mcp-http-handler'
import { handleMcpResponse, pendingMcpCalls, reportMcpProgress, sendMcpCall } from './session-mcp-call'
import { cancelForegroundCalls } from './mcp-foreground-calls'

const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  mock.send.mockReset().mockReturnValue(true)
  mock.session = {
    id: 'progress-session',
    mcpToken: 'synthetic-token',
    mcpInitialized: true,
    mcpLog: [],
    mcpCallCount: 0,
    lastActivityAt: new Date(),
    registeredTools: [],
    ws: { readyState: 1 },
  } as unknown as PtySession
})
afterEach(() => {
  for (const id of pendingMcpCalls.keys()) handleMcpResponse(id, { content: [] })
  vi.useRealTimers()
})

async function start(token: unknown, id = 0, modern = false) {
  const version = modern ? '2026-07-28' : '2025-11-25'
  const meta = modern
    ? { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} }
    : {}
  const response = await app.request('/mcp/progress-session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: 'Bearer synthetic-token',
      'MCP-Protocol-Version': version,
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'Grep',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'Grep', arguments: { pattern: 'TRACKER_NOT_LOADED' }, _meta: { ...meta, progressToken: token } },
    }),
  })
  expect(response.status).toBe(200)
  const frame = mock.send.mock.calls.at(-1)![1]
  expect(frame.input).toEqual({ pattern: 'TRACKER_NOT_LOADED' })
  expect(frame).not.toHaveProperty('progressToken')
  return { frame, body: response.text() }
}

it.each([0, 'search:7'])('bridges actual activity across the 300s idle window for token %s', async (token) => {
  const { frame, body } = await start(token)
  expect(frame.progress).toBe(true)
  const report = (step: number) => reportMcpProgress(mock.session.id, frame.requestId, step)
  for (let n = 1; n <= 12; n++) {
    report(n)
    report(n)
    report(n - 1)
    await vi.advanceTimersByTimeAsync(25_000)
  }
  await vi.advanceTimersByTimeAsync(1_000)
  handleMcpResponse(frame.requestId, { content: [{ type: 'text', text: 'done' }] })
  report(13)
  const events = (await body)
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  expect(events).toHaveLength(13)
  expect(events.slice(0, -1)).toEqual(
    Array.from({ length: 12 }, (_, i) => ({
      jsonrpc: '2.0',
      method: 'notifications/progress',
      params: { progressToken: token, progress: i + 1 },
    })),
  )
  expect(events.at(-1)).toMatchObject({ id: 0, result: { content: [{ text: 'done' }] } })
  expect(pendingMcpCalls.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([undefined, null, false, {}, 'active'])('never invents progress on a silent call (%j)', async (token) => {
  const { frame, body } = await start(token)
  expect(frame.progress).toBe(token === 'active' ? true : undefined)
  reportMcpProgress('other', frame.requestId, 5)
  for (const step of [-1, 0, 0.5, Infinity, NaN]) reportMcpProgress(mock.session.id, frame.requestId, step)
  await vi.advanceTimersByTimeAsync(301_000)
  expect(cancelForegroundCalls(mock.session.id, 0)).toBe(1)
  reportMcpProgress(mock.session.id, frame.requestId, 10)
  const sse = await body
  expect(sse.match(/: keepalive/g)).toHaveLength(12)
  expect(sse).not.toContain('notifications/progress')
  expect(pendingMcpCalls.size).toBe(0)
})

it('isolates simultaneous legacy and modern requests and coalesces advances', async () => {
  const legacy = await start('first', 1)
  const modern = await start('second', 2, true)
  reportMcpProgress(mock.session.id, legacy.frame.requestId, 1)
  reportMcpProgress(mock.session.id, modern.frame.requestId, 2)
  reportMcpProgress(mock.session.id, legacy.frame.requestId, 3)
  await vi.advanceTimersByTimeAsync(50_000)
  for (const [call, token, step] of [
    [modern, 'second', 2],
    [legacy, 'first', 3],
  ] as const) {
    handleMcpResponse(call.frame.requestId, { content: [] })
    const events = (await call.body).split('\n').filter((line) => line.includes('notifications/progress'))
    expect(events).toHaveLength(1)
    expect(JSON.parse(events[0]!.slice(6)).params).toEqual({ progressToken: token, progress: step })
  }
})
