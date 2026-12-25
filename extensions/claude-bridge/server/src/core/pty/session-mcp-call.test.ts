import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'

import {
  pendingMcpCalls,
  resendUndeliveredMcpCalls,
  sendMcpCall,
  rejectAllPending,
  rejectPendingForSession,
  handleMcpResponse,
  interruptPendingForSession,
  settleMcpResult,
  mcpCallTimeoutMs,
} from './session-mcp-call.js'
import type { PtySession } from '../types/pty'
import { socketWriteCompleted } from '../utils/socket-writes'
import type { WebSocket } from 'ws'

/** Сокет, повторяющий поведение настоящего при переполнении буфера: он
 *  остаётся OPEN, но `sendToClient` отбрасывает кадр, потому что
 *  `bufferedAmount` выше 16 МиБ. Ровно этот случай и терялся. */
function socket(options: { open?: boolean; buffered?: number; throwOnSend?: boolean } = {}) {
  const frames: string[] = []
  return {
    frames,
    ws: {
      readyState: options.open === false ? 3 : 1,
      bufferedAmount: options.buffered ?? 0,
      send(payload: string) {
        if (options.throwOnSend) throw new Error('socket is racing shut')
        frames.push(payload)
      },
    },
  }
}

function session(ws: unknown): PtySession {
  return {
    id: 'session-under-test',
    ws,
    mcpCallCount: 0,
    inputCount: 0,
    mcpInitialized: true,
    mcpLastError: null,
    lastActivityAt: new Date(),
  } as unknown as PtySession
}

const OVER_CAP = 17 * 1024 * 1024

function pendingFor(sessionId: string) {
  return [...pendingMcpCalls.values()].filter((call) => call.sessionId === sessionId)
}

/** Единственный ожидаемый вызов сессии: падает с внятным текстом, если их не
 *  один, вместо `possibly undefined` у обращения по индексу. */
function onlyPending(sessionId: string) {
  const calls = pendingFor(sessionId)
  expect(calls).toHaveLength(1)
  return calls[0]!
}

describe('INC-2026-0011: состояние доставки интерактивного MCP-вызова', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    rejectAllPending('test cleanup')
    vi.useRealTimers()
  })

  it('отброшенный по переполнению буфера вызов НЕ считается доставленным', () => {
    const live = socket({ buffered: OVER_CAP })
    const target = session(live.ws)

    void sendMcpCall(target, 'AskUserQuestion', { questions: [] }).catch(() => {})

    expect(live.frames).toHaveLength(0)
    expect(onlyPending(target.id).delivered).toBe(false)
  })

  it('успешная отправка помечается доставленной', () => {
    const live = socket()
    const target = session(live.ws)

    void sendMcpCall(target, 'AskUserQuestion', { questions: [] }).catch(() => {})

    expect(live.frames).toHaveLength(1)
    expect(onlyPending(target.id).delivered).toBe(true)
  })

  it('исключение при отправке тоже оставляет вызов недоставленным', () => {
    const live = socket({ throwOnSend: true })
    const target = session(live.ws)

    void sendMcpCall(target, 'AskUserQuestion', { questions: [] }).catch(() => {})

    expect(onlyPending(target.id).delivered).toBe(false)
  })

  it('после освобождения буфера повтор доходит и закрывает потерю', () => {
    // Полный сценарий инцидента: переполнение -> сброс -> повторное
    // подключение. До исправления повтор пропускал запрос, потому что тот
    // ошибочно числился доставленным.
    const stalled = socket({ buffered: OVER_CAP })
    const target = session(stalled.ws)
    void sendMcpCall(target, 'AskUserQuestion', { questions: [] }).catch(() => {})
    expect(stalled.frames).toHaveLength(0)

    const fresh = socket()
    const reattached = session(fresh.ws)
    Object.defineProperty(reattached, 'id', { value: target.id })

    resendUndeliveredMcpCalls(reattached)

    expect(fresh.frames).toHaveLength(1)
    expect(onlyPending(target.id).delivered).toBe(true)
  })

  it('повтор в переполненный сокет не помечает вызов доставленным', () => {
    const stalled = socket({ buffered: OVER_CAP })
    const target = session(stalled.ws)
    void sendMcpCall(target, 'AskUserQuestion', { questions: [] }).catch(() => {})

    const stillStalled = socket({ buffered: OVER_CAP })
    const reattached = session(stillStalled.ws)
    Object.defineProperty(reattached, 'id', { value: target.id })

    resendUndeliveredMcpCalls(reattached)

    expect(stillStalled.frames).toHaveLength(0)
    expect(onlyPending(target.id).delivered).toBe(false)
  })
})

describe('INC-2026-0080 request backpressure', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    rejectAllPending('test cleanup')
    vi.useRealTimers()
  })

  it('retries after buffer drain without a reconnect, then stops after enqueue', async () => {
    const live = socket({ buffered: OVER_CAP })
    const target = session(live.ws)
    const response = sendMcpCall(target, 'Read', { file_path: 'synthetic' })
    expect(live.frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(live.frames).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(1) // The request deadline, with no retry clock.
    live.ws.bufferedAmount = 0
    socketWriteCompleted(live.ws as unknown as WebSocket)()
    await Promise.resolve()
    expect(live.frames).toHaveLength(1)
    const id = JSON.parse(live.frames[0]!).requestId
    vi.advanceTimersByTime(3000)
    expect(live.frames).toHaveLength(1)
    handleMcpResponse(id, 'done')
    await expect(response).resolves.toBe('done')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects a permanently oversized request instead of waiting for a tool timeout', async () => {
    const response = sendMcpCall(session(socket().ws), 'Write', { content: 'x'.repeat(OVER_CAP) })
    await expect(response).rejects.toThrow('frame limit')
    expect(pendingMcpCalls.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('MCP retry ownership cleanup', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    rejectAllPending('test cleanup')
    vi.useRealTimers()
  })

  it('clears an undelivered interactive retry when its owning session ends', async () => {
    const live = socket({ buffered: OVER_CAP })
    const target = session(live.ws)
    const response = sendMcpCall(target, 'AskUserQuestion', {})
    const failure = expect(response).rejects.toThrow('session ended')
    rejectPendingForSession(target.id, 'session ended')
    await failure
    vi.advanceTimersByTime(3000)
    expect(live.frames).toHaveLength(0)
    expect(pendingMcpCalls.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears transport retries when the owning request deadline expires', async () => {
    const live = socket({ buffered: OVER_CAP })
    const response = sendMcpCall(session(live.ws), 'synthetic-default-deadline', {})
    const failure = expect(response).rejects.toThrow('MCP call timeout')
    await vi.advanceTimersByTimeAsync(120_000)
    await failure
    expect(live.frames).toHaveLength(0)
    expect(pendingMcpCalls.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('INC-2026-0096: interrupt of the calls a session still waits on', () => {
  afterEach(() => {
    rejectAllPending('test cleanup')
  })

  it('cancels a delivered call on the client and rejects it as interrupted', async () => {
    const live = socket()
    const target = session(live.ws)
    const call = sendMcpCall(target, 'Bash', { command: 'sleep 90' })
    const requestId = JSON.parse(live.frames[0]!).requestId as string

    expect(interruptPendingForSession(target)).toBe(1)

    await expect(call).rejects.toThrow('Interrupted by user')
    expect(live.frames.slice(1).map((frame) => JSON.parse(frame))).toEqual([{ type: 'mcp:cancel', requestId }])
    expect(pendingFor(target.id)).toHaveLength(0)
    // The client still reports its "cancelled" result; it must be acknowledged.
    expect(settleMcpResult(target.id, { type: 'mcp:response', requestId, result: 'cancelled' })).toBe(true)
  })

  it('drops a call the client never received without sending a cancel', async () => {
    const live = socket({ buffered: OVER_CAP })
    const target = session(live.ws)
    const call = sendMcpCall(target, 'Bash', { command: 'sleep 90' })

    expect(interruptPendingForSession(target)).toBe(1)
    live.ws.bufferedAmount = 0

    await expect(call).rejects.toThrow('Interrupted by user')
    expect(live.frames).toHaveLength(0)
  })

  it('leaves the calls of another session alone', () => {
    const live = socket()
    const target = session(live.ws)
    void sendMcpCall(target, 'Bash', { command: 'sleep 90' }).catch(() => {})

    expect(interruptPendingForSession({ ...target, id: 'another-session' })).toBe(0)

    expect(onlyPending(target.id).delivered).toBe(true)
    expect(live.frames).toHaveLength(1)
  })
})

describe('Bridge-side deadline of a forwarded tool call', () => {
  const tools = {
    registeredTools: [{ name: 'picker__choose_icon', description: '', inputSchema: {} }],
  } as unknown as PtySession

  it('lets a user MCP server tool outlast the 10-minute human window and the host cap', () => {
    expect(mcpCallTimeoutMs(tools, 'picker__choose_icon')).toBe(31 * 60_000)
  })

  it('keeps the existing limits of built-in, heavy and interactive tools', () => {
    expect(mcpCallTimeoutMs(tools, 'WidgetShow')).toBe(120_000)
    expect(mcpCallTimeoutMs(tools, 'Bash')).toBe(30 * 60_000)
    expect(mcpCallTimeoutMs(tools, 'AskUserQuestion')).toBeNull()
  })

  it('times a forwarded external tool call out only after the external deadline', async () => {
    vi.useFakeTimers()
    try {
      const live = socket()
      const target = { ...session(live.ws), ...tools } as PtySession
      const outcome = sendMcpCall(target, 'picker__choose_icon', {})
      const settled = vi.fn()
      outcome.then(settled, settled)
      await vi.advanceTimersByTimeAsync(31 * 60_000 - 1)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(outcome).rejects.toThrow('MCP call timeout (1860000ms): picker__choose_icon')
    } finally {
      rejectAllPending('test cleanup')
      vi.useRealTimers()
    }
  })
})
