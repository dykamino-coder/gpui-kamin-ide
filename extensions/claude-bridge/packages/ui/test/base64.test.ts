import { expect, it } from 'vitest'
import { encodeBase64 } from '../base64'

it('encodes only the visible bytes with exact padding across fallback chunks', () => {
  for (const length of [0, 1, 2, 3, 6143, 6144, 6145, 12290]) {
    const view = Uint8Array.from({ length: length + 4 }, (_, i) => i).subarray(2, length + 2)
    const expected = Buffer.from(view).toString('base64')
    expect(encodeBase64(view)).toBe(expected)
    Object.defineProperty(view, 'toBase64', { value: undefined })
    expect(encodeBase64(view)).toBe(expected)
  }
})
