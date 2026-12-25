// INC-2026-0186, the other path: a short network cut (the client's socket drops
// without `session:end`) must not fail a tool call the engine is waiting on. The
// session is detached, the call stays pending, and the reattached client either
// answers the call it still runs or gets it again if it never received it. The
// Reconnect action is not this path: it ends the session and its process.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { PtySession } from '../types/pty'
import { rejectPendingForSession, sendMcpCall, settleMcpResult } from './session-mcp-call'
import { reconcileReportedCalls } from './mcp-call-report'

const sid = 'network-cut'
const socket = () => {
  const frames: Array<{ type: string; requestId?: string }> = []
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => frames.push(JSON.parse(raw)),
  })
  return { ws, frames }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  rejectPendingForSession(sid, 'test cleanup')
  vi.useRealTimers()
})

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s: an 8 s cut keeps the in-flight call; the reattached client that still runs it answers it',
  async (engine) => {
    const first = socket()
    const session = {
      id: sid,
      engine,
      ws: first.ws,
      mcpCallCount: 0,
      pendingElicitations: new Map(),
    } as unknown as PtySession
    let settled: 'pending' | 'answered' | 'failed' = 'pending'
    const call = sendMcpCall(session, 'Bash', { command: 'sleep 30' }, undefined, `req-${engine}`).then(
      (value) => ((settled = 'answered'), value),
      () => (settled = 'failed'),
    )
    expect(first.frames.map((f) => f.type)).toEqual(['mcp:call'])
    first.ws.readyState = 3
    first.ws.emit('close')
    await vi.advanceTimersByTimeAsync(8_000)
    expect(settled).toBe('pending')
    const second = socket()
    session.ws = second.ws as unknown as PtySession['ws']
    // The client's report lists the call it is still running: nothing is sent twice.
    reconcileReportedCalls(session, new Set([`req-${engine}`]), undefined)
    expect(second.frames).toEqual([])
    const result = { content: [{ type: 'text', text: 'slept' }] }
    expect(settleMcpResult(sid, { type: 'mcp:response', requestId: `req-${engine}`, result } as never)).toBe(true)
    expect(await call).toEqual(result)
    expect(settled).toBe('answered')
  },
)

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s: a call the reattached client never received is delivered to it once and answered',
  async (engine) => {
    const first = socket()
    const session = {
      id: sid,
      engine,
      ws: first.ws,
      mcpCallCount: 0,
      pendingElicitations: new Map(),
    } as unknown as PtySession
    const call = sendMcpCall(session, 'Bash', { command: 'sleep 30' }, undefined, `lost-${engine}`)
    first.ws.readyState = 3
    await vi.advanceTimersByTimeAsync(8_000)
    const second = socket()
    session.ws = second.ws as unknown as PtySession['ws']
    reconcileReportedCalls(session, new Set(), undefined)
    reconcileReportedCalls(session, new Set(), undefined)
    expect(second.frames.map((f) => [f.type, f.requestId])).toEqual([['mcp:call', `lost-${engine}`]])
    const result = { content: [{ type: 'text', text: 'slept' }] }
    settleMcpResult(sid, { type: 'mcp:response', requestId: `lost-${engine}`, result } as never)
    expect(await call).toEqual(result)
  },
)
