import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpResultOutbox, MCP_RESULT_LIMITS } from '@kamin/bridge-client/host'

let outbox: McpResultOutbox
let frames: string[]
let open: boolean
beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  open = false
  outbox = new McpResultOutbox(frame => { if (!open) return false; frames.push(frame); return true })
})
afterEach(() => { outbox.dispose(); vi.useRealTimers() })

describe('bounded acknowledged MCP outcomes', () => {
  it.each(['success', 'error', 'denial'])('retries %s after disconnect without settling before ack', async kind => {
    const outcome = kind === 'denial'
      ? { type: 'mcp:denied' as const, requestId: 'r', reason: 'denied' }
      : { type: 'mcp:response' as const, requestId: 'r', result: kind }
    let completed = false
    const result = outbox.deliver('s', outcome).then(() => { completed = true })
    await Promise.resolve()
    expect(frames).toHaveLength(0)
    expect(completed).toBe(false)
    open = true
    outbox.attach('s')
    expect(frames).toHaveLength(1)
    outbox.detach()
    vi.advanceTimersByTime(3000)
    expect(frames).toHaveLength(1)
    outbox.attach('s')
    expect(frames[1]).toBe(frames[0])
    // Ack for another tab/session cannot release this result.
    outbox.acknowledge('other', 'r', true)
    expect(completed).toBe(false)
    outbox.acknowledge('s', 'r', true)
    await result
    outbox.acknowledge('s', 'r', true)
    vi.advanceTimersByTime(3000)
    expect(frames).toHaveLength(2)
  })

  it('retains a frame if enqueue succeeds but the acknowledgement is lost', async () => {
    open = true
    outbox.attach('s')
    const result = outbox.deliver('s', { type: 'mcp:response', requestId: 'r', result: 'value' })
    vi.advanceTimersByTime(1000)
    expect(frames).toHaveLength(2)
    expect(frames[0]).toBe(frames[1])
    outbox.acknowledge('s', 'r', true)
    await result
  })

  it('reports deadline, session replacement and explicit teardown failures', async () => {
    const expired = expect(outbox.deliver('s', { type: 'mcp:response', requestId: 'a', result: 1 })).rejects.toThrow('timed out')
    vi.advanceTimersByTime(MCP_RESULT_LIMITS.lifetimeMs)
    await expired
    const replaced = expect(outbox.deliver('s', { type: 'mcp:response', requestId: 'b', result: 1 })).rejects.toThrow('ended server session')
    outbox.attach('new')
    await replaced
    const ended = expect(outbox.deliver('new', { type: 'mcp:response', requestId: 'c', result: 1 })).rejects.toThrow('cancelled')
    outbox.dispose()
    await ended
    expect(vi.getTimerCount()).toBe(0)
  })

  // Serializes the whole count of 3 MB results: real work whose duration is the
  // machine's load, not a property of the outbox (its own clock is faked).
  it('bounds count, frame bytes and total bytes, and frees capacity after ack', { timeout: 30_000 }, async () => {
    outbox.attach('s')
    const rejected: Promise<unknown>[] = []
    for (let i = 0; i < MCP_RESULT_LIMITS.count; i++) {
      rejected.push(outbox.deliver('s', { type: 'mcp:response', requestId: String(i), result: 1 }).catch(() => {}))
    }
    await expect(outbox.deliver('s', { type: 'mcp:response', requestId: 'overflow', result: 1 })).rejects.toThrow('capacity')
    outbox.dispose()
    await Promise.all(rejected)
    frames = []
    const large: Promise<unknown>[] = []
    open = true
    outbox.attach('s')
    for (let i = 0; i < MCP_RESULT_LIMITS.count; i++) {
      large.push(outbox.deliver('s', { type: 'mcp:response', requestId: String(i), result: 'x'.repeat(3 * 1024 * 1024) }).catch(() => {}))
    }
    expect(frames.reduce((sum, frame) => sum + Buffer.byteLength(frame), 0)).toBeLessThanOrEqual(MCP_RESULT_LIMITS.bytes)
    expect(JSON.parse(frames.at(-1)!).result.isError).toBe(true)
    for (let i = 0; i < MCP_RESULT_LIMITS.count; i++) outbox.acknowledge('s', String(i), true)
    await Promise.all(large)
    const next = outbox.deliver('s', { type: 'mcp:response', requestId: 'fresh', result: 1 })
    outbox.acknowledge('s', 'fresh', true)
    await next
  })

  it('reports server timeout/destruction rejection instead of local completion', async () => {
    outbox.attach('s')
    const result = expect(outbox.deliver('s', { type: 'mcp:response', requestId: 'r', result: 1 })).rejects.toThrow('no longer accepts')
    outbox.acknowledge('s', 'r', false)
    await result
  })
})


describe('INC-2026-0080 oversized outcomes', () => {
  it.each(['x', 'Ж', '\\'])('returns an acknowledged bounded error for large UTF-8/escaped %s output', async char => {
    open = true
    outbox.attach('s')
    const pending = outbox.deliver('s', { type: 'mcp:response', requestId: 'big', result: char.repeat(MCP_RESULT_LIMITS.frameBytes) })
    void pending.catch(() => {})
    expect(frames).toHaveLength(1)
    const frame = JSON.parse(frames[0]!)
    expect(Buffer.byteLength(frames[0]!)).toBeLessThan(1024)
    expect(frame.requestId).toBe('big')
    expect(frame.result.isError).toBe(true)
    expect(frame.result.content[0].text).toContain('exceeds')
    outbox.acknowledge('s', 'big', true)
    await pending
  })
})

describe('task outcomes across replacement PTYs', () => {
  it('resends the stored task frame immediately on same-session reconnect without decoding it', async () => {
    open = true
    outbox.attach('s', 'owner')
    const pending = outbox.deliver('s', { type: 'mcp:response', requestId: 'task', taskOwner: 'owner', result: 'Ж'.repeat(1024) })
    outbox.detach()
    const parse = vi.spyOn(JSON, 'parse')
    let decoded: boolean
    try {
      outbox.attach('s', 'owner')
      decoded = parse.mock.calls.some(([text]) => text === frames[0])
    } finally { parse.mockRestore() }
    outbox.acknowledge('s', 'task', true)
    await pending
    expect(frames).toEqual([frames[0], frames[0]])
    expect(decoded).toBe(false)
  })

  it('passes the exact UTF-8 byte count to the transport after rebinding a task', async () => {
    const send = vi.fn((_frame: string, _bytes: number) => true)
    const queue = new McpResultOutbox(send)
    try {
      queue.attach('one', 'owner')
      const pending = queue.deliver('one', { type: 'mcp:response', requestId: 'r', taskOwner: 'owner', result: '😀Ж' })
      queue.attach('longer', 'owner')
      queue.acknowledge('longer', 'r', true)
      await pending
      expect(send).toHaveBeenCalledTimes(2)
      for (const [frame, bytes] of send.mock.calls) expect(bytes).toBe(Buffer.byteLength(frame))
    } finally { queue.dispose() }
  })

  it('retains an unacknowledged task and rebinds it only to the same owner', async () => {
    open = true
    outbox.attach('old', 'owner')
    const pending = outbox.deliver('old', { type: 'mcp:response', requestId: 'task', taskOwner: 'owner', result: 'once' })
    outbox.detach()
    vi.advanceTimersByTime(MCP_RESULT_LIMITS.lifetimeMs + 1000)
    expect(frames).toHaveLength(1)
    outbox.attach('replacement', 'owner')
    expect(JSON.parse(frames.at(-1)!)).toMatchObject({ sessionId: 'replacement', taskOwner: 'owner', result: 'once' })
    outbox.acknowledge('old', 'task', true)
    expect(vi.getTimerCount()).toBe(1)
    outbox.acknowledge('replacement', 'task', true)
    await expect(pending).resolves.toMatchObject({ sessionId: 'replacement', result: 'once' })
  })

  it('binds a result that finishes after reattach and preserves owner on compact errors', async () => {
    open = true
    outbox.attach('replacement', 'owner')
    const pending = outbox.deliver('old', { type: 'mcp:response', requestId: 'task', taskOwner: 'owner', result: 'x'.repeat(MCP_RESULT_LIMITS.frameBytes) })
    expect(JSON.parse(frames[0]!)).toMatchObject({ sessionId: 'replacement', taskOwner: 'owner', result: { isError: true } })
    outbox.acknowledge('replacement', 'task', true)
    await pending
    await expect(outbox.deliver('old', { type: 'mcp:response', requestId: 'foreign', taskOwner: 'other', result: 1 })).rejects.toThrow('owner mismatch')
  })

  it('drops a task on owner replacement and expires a disconnected task after 24 hours', async () => {
    outbox.attach('old', 'owner')
    const foreign = expect(outbox.deliver('old', { type: 'mcp:response', requestId: 'task', taskOwner: 'owner', result: 1 })).rejects.toThrow('ended server session')
    outbox.attach('other', 'other-owner')
    await foreign
    const expired = expect(outbox.deliver('other', { type: 'mcp:response', requestId: 'expiry', taskOwner: 'other-owner', result: 1 })).rejects.toThrow('timed out')
    outbox.detach()
    vi.advanceTimersByTime(86_400_000)
    await expired
    expect(vi.getTimerCount()).toBe(0)
  })
})
