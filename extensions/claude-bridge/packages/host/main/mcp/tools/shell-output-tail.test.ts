import { expect, it } from 'vitest'
import { OutputTail, PREVIEW_LIMIT, shellPreview } from './shell-output-tail'

function suffix(text: string, size: number) {
  return text.slice(-size).replace(/^[\udc00-\udfff]/, '')
}

it('agrees with the full stream across fragment sizes and independent polls', () => {
  const cap = 100 * 1024
  const tail = new OutputTail(cap)
  let written = ''
  let cursor = 0
  const sizes = [1, 8, 35, 4095, 4096, 32768, cap + 11, 23]
  for (let i = 0; i < 75; i++) {
    const chunk = '🙂' + 'a'.repeat(sizes[i % sizes.length]!) + i
    tail.push(chunk)
    written += chunk
    const preview = suffix(written, PREVIEW_LIMIT)
    expect(tail.last(PREVIEW_LIMIT) === preview).toBe(true)
    if (i % 5 === 0) {
      const unread = written.slice(cursor)
      const expected = suffix(unread, cap)
      const { fresh, lost } = tail.read()
      expect(fresh === expected).toBe(true)
      expect(lost).toBe(unread.length - expected.length)
      expect(tail.read()).toEqual({ fresh: '', lost: 0 })
      expect(tail.last(PREVIEW_LIMIT) === preview).toBe(true)
      cursor = written.length
    }
  }
})

it('reports the exact unread loss when the cap splits a surrogate pair', () => {
  const tail = new OutputTail(5)
  tail.push('abc🙂')
  tail.push('1234')
  expect(tail.read()).toEqual({ fresh: '1234', lost: 5 })
  tail.push('z')
  expect(tail.read()).toEqual({ fresh: 'z', lost: 0 })
  expect(tail.last()).toBe('1234z')
})

it('bounds combined previews when the boundary falls in either stream or the separator', () => {
  const stdout = new OutputTail(100 * 1024)
  const text = '🙂'.repeat(PREVIEW_LIMIT)
  stdout.push(text)
  for (const n of [0, 1, 27, PREVIEW_LIMIT - 3, PREVIEW_LIMIT, PREVIEW_LIMIT + 10]) {
    const stderr = new OutputTail(100 * 1024)
    const err = 'e'.repeat(n)
    stderr.push(err)
    const expected = suffix(text + (n ? '\n--- stderr ---\n' + err : ''), PREVIEW_LIMIT)
    expect(shellPreview(stdout, stderr) === expected).toBe(true)
  }
})
