import { afterEach, expect, it, vi } from 'vitest'
import { McpResultOutbox, MCP_RESULT_LIMITS, type McpOutcome } from '@kamin/bridge-client/host'

afterEach(() => vi.useRealTimers())

it('tries each blocked result once per burst, then retries on transport recovery', async () => {
  vi.useFakeTimers()
  const send = vi.fn(() => false)
  const queue = new McpResultOutbox(send)
  queue.attach('s')
  const ids = Array.from({ length: MCP_RESULT_LIMITS.count }, (_, i) => String(i))
  const pending = ids.map(requestId => queue.deliver('s', { type: 'mcp:response', requestId, result: requestId }))
  const attempts = send.mock.calls.length
  send.mockReturnValue(true)
  vi.advanceTimersByTime(MCP_RESULT_LIMITS.retryMs)
  for (const id of ids) queue.acknowledge('s', id, true)
  expect(await Promise.all(pending)).toHaveLength(ids.length)
  expect(attempts).toBe(ids.length)
  expect(send).toHaveBeenCalledTimes(2 * ids.length)
  expect(vi.getTimerCount()).toBe(0)
})

it('retries a lone blocked result promptly without waiting for another acknowledgement', async () => {
  vi.useFakeTimers()
  const send = vi.fn(() => false)
  const queue = new McpResultOutbox(send)
  queue.attach('s')
  const result = queue.deliver('s', { type: 'mcp:response', requestId: 'one', result: 'saved' })
  vi.advanceTimersByTime(45)
  send.mockReturnValue(true)
  vi.advanceTimersByTime(100)
  const attempts = send.mock.calls.length
  const accepted = send.mock.results.filter(r => r.value === true).length
  vi.advanceTimersByTime(500)
  queue.acknowledge('s', 'one', true)
  await result
  expect(accepted).toBe(1)
  expect(send).toHaveBeenCalledTimes(attempts)
  expect(vi.getTimerCount()).toBe(0)
})

it('shares a bounded drain timer across a blocked burst and cancels it on detach', async () => {
  vi.useFakeTimers()
  const send = vi.fn(() => false)
  const queue = new McpResultOutbox(send)
  queue.attach('s')
  const pending = ['a', 'b'].map(requestId => queue.deliver('s', { type: 'mcp:response', requestId, result: 1 }))
  const timers = vi.getTimerCount()
  vi.advanceTimersByTime(900)
  const attempts = send.mock.calls.length
  queue.detach()
  const remaining = vi.getTimerCount()
  vi.advanceTimersByTime(2000)
  expect(send).toHaveBeenCalledTimes(attempts)
  send.mockReturnValue(true)
  queue.attach('s')
  for (const id of ['a', 'b']) queue.acknowledge('s', id, true)
  await Promise.all(pending)
  expect(timers).toBe(2)
  expect(remaining).toBe(1)
  expect(attempts).toBeGreaterThan(2)
  expect(attempts).toBeLessThanOrEqual(12)
  expect(vi.getTimerCount()).toBe(0)
})

it('drains blocked frames on acknowledgement without a second send of in-flight results', async () => {
  vi.useFakeTimers()
  const sent: string[] = []
  let ready = true
  const queue = new McpResultOutbox(frame => {
    if (!ready) return false
    sent.push(JSON.parse(frame).requestId)
    return true
  })
  queue.attach('s')
  const deliver = (requestId: string) => queue.deliver('s', { type: 'mcp:response', requestId, result: 1 })
  const first = deliver('1')
  ready = false
  const second = deliver('2')
  ready = true
  queue.acknowledge('s', '1', true)
  await first
  const beforeRetry = [...sent]
  queue.acknowledge('s', '2', true)
  await second
  expect(beforeRetry).toEqual(['1', '2'])
  expect(vi.getTimerCount()).toBe(0)
})

it('rebinds only the session envelope without decoding the serialized tool result', async () => {
  const frames: string[] = []
  const queue = new McpResultOutbox<McpOutcome & { sessionId?: string }>(frame => { frames.push(frame); return true })
  const old = 'old"\n😀'
  const next = 'new\\Ж'
  queue.attach(old, 'owner')
  const result = { nested: { sessionId: old }, text: old.repeat(1000) }
  const pending = queue.deliver(old, { type: 'mcp:response', sessionId: old, requestId: 'r', taskOwner: 'owner', result })
  const parse = vi.spyOn(JSON, 'parse')
  let decoded: boolean
  try {
    queue.attach(next, 'owner')
    decoded = parse.mock.calls.some(([value]) => value === frames[0])
  } finally { parse.mockRestore() }
  queue.acknowledge(next, 'r', true)
  expect(await pending).toMatchObject({ sessionId: next, result })
  expect(decoded).toBe(false)
  expect(JSON.parse(frames[1]!)).toMatchObject({ sessionId: next, result })
})
