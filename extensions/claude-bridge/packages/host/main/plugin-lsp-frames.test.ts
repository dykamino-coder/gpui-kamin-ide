import { expect, it } from 'vitest'
import { LspFrameDecoder, LSP_MAX_HEADER_BYTES } from './plugin-lsp-frames'

function frame(value: object, headerSize = 0): Buffer {
  const body = JSON.stringify(value)
  const header = `Content-Length: ${Buffer.byteLength(body)}\r\nX-Test: `.padEnd(headerSize, 'a')
  return Buffer.from(header + '\r\n\r\n' + body)
}

it('accepts a full header with a fragmented delimiter while enforcing the byte limit', () => {
  const data = frame({}, LSP_MAX_HEADER_BYTES)
  for (const split of [1, 2, 3]) {
    const decoder = new LspFrameDecoder()
    const offset = LSP_MAX_HEADER_BYTES + split
    expect(decoder.push(data.subarray(0, offset))).toEqual([])
    expect(decoder.push(data.subarray(offset))).toEqual([{}])
  }
  expect(() => new LspFrameDecoder().push(frame({}, LSP_MAX_HEADER_BYTES + 1))).toThrow('header exceeded')
})

it('decodes mixed fragmented and coalesced frames without retaining caller memory', () => {
  const expected = [{ id: 1 }, { result: '漢🌍'.repeat(5000) }, { id: 3 }, { id: 4 }]
  const data = Buffer.concat(expected.map(value => frame(value)))
  for (const size of [1, 27, 1024, data.length - 5]) {
    const decoder = new LspFrameDecoder()
    const actual = []
    for (let start = 0; start < data.length; start += size) {
      const chunk = Buffer.from(data.subarray(start, start + size))
      actual.push(...decoder.push(chunk))
      chunk.fill(0)
    }
    expect(actual).toEqual(expected)
  }
})

it('drops partial body state on reset', () => {
  const decoder = new LspFrameDecoder()
  decoder.push(frame({ result: 'x'.repeat(200) }).subarray(0, 90))
  decoder.reset()
  expect(decoder.push(frame({ id: 2 }))).toEqual([{ id: 2 }])
})
