import { expect, it } from 'vitest'
import { SseStreamParser } from './sse-parser'

const delta = (text: string) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
const data = (text: string) => 'data: ' + JSON.stringify(delta(text))

it('keeps each answer fragment when line endings change within one read', () => {
  const stream = data('a') + '\r\n\r\n' + data('b') + '\n\n' + data('c') + '\r\n\r\n'
  for (let cut = 0; cut <= stream.length; cut++) {
    const parser = new SseStreamParser()
    const events = [...parser.push(stream.slice(0, cut)), ...parser.push(stream.slice(cut)), ...parser.end()]
    expect(events).toEqual([delta('a'), delta('b'), delta('c')])
  }
})

it('does not count a split separator against a full event', () => {
  const body = data('full')
  const parser = new SseStreamParser(body.length)
  expect(parser.push(body + '\r\n\r')).toEqual([])
  expect(parser.push('\n')).toEqual([delta('full')])
  expect(parser.overflowed).toBe(false)
})
