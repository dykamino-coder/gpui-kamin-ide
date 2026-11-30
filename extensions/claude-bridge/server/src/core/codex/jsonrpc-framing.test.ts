import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { JsonRpcConnection } from './jsonrpc'

/** Feeds one notification frame of about `bytes` torn into `chunk`-byte
 *  pieces straight into the connection's data listener, timed. */
function feedTorn(bytes: number, chunk: number): { ms: number; got: number } {
  const input = new PassThrough()
  const conn = new JsonRpcConnection(input, new PassThrough())
  let got = 0
  conn.onNotification((_method, params) => {
    got = ((params as { text: string }).text ?? '').length
  })
  const frame = Buffer.from(JSON.stringify({ method: 'n', params: { text: 'x'.repeat(bytes) } }) + '\n')
  const started = performance.now()
  for (let at = 0; at < frame.length; at += chunk) input.emit('data', frame.subarray(at, at + chunk))
  const ms = performance.now() - started
  conn.close()
  return { ms, got }
}

describe('JsonRpcConnection framing cost', () => {
  it('parses a frame torn into thousands of chunks in time linear in its size', () => {
    feedTorn(1 << 20, 4096) // warm-up
    const small = feedTorn(4 << 20, 4096) // 1 024 chunks
    const large = feedTorn(16 << 20, 4096) // 4 096 chunks
    expect(small.got).toBe(4 << 20)
    expect(large.got).toBe(16 << 20)
    console.log(
      `torn frame: 4 MiB/1024 chunks ${small.ms.toFixed(1)} ms, 16 MiB/4096 chunks ${large.ms.toFixed(1)} ms, ` +
        `ratio ${(large.ms / small.ms).toFixed(2)} (linear 4, quadratic 16)`,
    )
    // 4× the bytes and 4× the chunks: linear work grows ~4×, rescanning the
    // whole buffer per chunk would grow ~16×.
    expect(large.ms / small.ms).toBeLessThan(8)
  })

  it('still closes on a torn line over the limit', () => {
    const input = new PassThrough()
    const conn = new JsonRpcConnection(input, new PassThrough(), { maxLineBytes: 10_000 })
    let reason = ''
    conn.onClose((error) => (reason = error.message))
    for (let i = 0; i < 4; i++) input.emit('data', Buffer.from('y'.repeat(4096)))
    expect(conn.closed).toBe(true)
    expect(reason).toContain('line exceeds 10000 bytes')
  })
})
