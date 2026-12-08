import { afterEach, describe, expect, it, vi } from 'vitest'
import { SseStreamParser } from './sse-parser'

const event = (text: string) =>
  `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}`

afterEach(() => vi.restoreAllMocks())

describe('SSE stream parser', () => {
  it.each([
    ['\n\n', 'LF'],
    ['\r\n\r\n', 'CRLF'],
  ])('returns every event when the stream is cut at any position (%s boundaries: %s)', (boundary) => {
    const stream = ['one', 'two', 'three'].map((text) => event(text) + boundary).join('')
    for (let cut = 1; cut < stream.length; cut++) {
      const parser = new SseStreamParser()
      const events = [...parser.push(stream.slice(0, cut)), ...parser.push(stream.slice(cut)), ...parser.end()]
      expect(events.map((e) => (e as { delta: { text: string } }).delta.text)).toEqual(['one', 'two', 'three'])
    }
  })

  it('searches only the new part of an unfinished event', () => {
    const parser = new SseStreamParser()
    const chunk = 'x'.repeat(1000)
    parser.push('data: "')
    const indexOf = vi.spyOn(String.prototype, 'indexOf')
    let held = 'data: "'.length
    for (let i = 0; i < 50; i++) {
      indexOf.mockClear()
      parser.push(chunk)
      for (const call of indexOf.mock.calls) expect(call[1]).toBeGreaterThanOrEqual(held - 3)
      held += chunk.length
    }
  })

  it('releases an unfinished event that outgrows the limit and returns nothing more', () => {
    const parser = new SseStreamParser(4096)
    const first = parser.push(event('kept') + '\n\n' + 'data: "' + 'x'.repeat(2000))
    expect(first).toHaveLength(1)
    expect(parser.overflowed).toBe(false)
    expect(parser.push('x'.repeat(3000))).toEqual([])
    expect(parser.overflowed).toBe(true)
    expect((parser as unknown as { buf: string }).buf).toBe('')
    expect(parser.push('"\n\n' + event('late') + '\n\n')).toEqual([])
    expect(parser.end()).toEqual([])
  })

  it('keeps an event of exactly the limit', () => {
    const body = event('y'.repeat(100))
    const parser = new SseStreamParser(body.length)
    expect(parser.push(body)).toEqual([])
    expect(parser.overflowed).toBe(false)
    expect(parser.push('\n\n')).toHaveLength(1)
  })
})
