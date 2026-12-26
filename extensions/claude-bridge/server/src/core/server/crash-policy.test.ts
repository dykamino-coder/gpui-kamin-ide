import { expect, it } from 'vitest'
import { crashJudge } from './crash-policy'

const coded = (code: string) => Object.assign(new Error('socket hang up'), { code })

it('takes a broken connection for what it is, by its code, its cause or its text', () => {
  const judge = crashJudge()
  expect(judge(coded('ECONNRESET'))).toBe('broken-connection')
  expect(judge(new Error('fetch failed', { cause: coded('UND_ERR_SOCKET') }))).toBe('broken-connection')
  expect(judge(new Error('terminated'))).toBe('broken-connection')
  expect(judge(Object.assign(new Error('gone'), { name: 'AbortError' }))).toBe('broken-connection')
})

it('goes on after a stray error and after a stack overflow, not out of memory', () => {
  const judge = crashJudge()
  expect(judge(new TypeError('x is not a function'))).toBe('survive')
  expect(judge(new RangeError('Maximum call stack size exceeded'))).toBe('survive')
  expect(judge(new RangeError('Array buffer allocation failed: out of memory'))).toBe('out-of-memory')
})

it('ends a loop of errors, and counts neither old ones nor broken connections', () => {
  let time = 0
  const judge = crashJudge(() => time)
  for (let i = 0; i < 20; i++) expect(judge(new Error('state'))).toBe('survive')
  expect(judge(coded('EPIPE'))).toBe('broken-connection')
  expect(judge(new Error('state'))).toBe('crash-loop')
  time = 10_001
  expect(judge(new Error('state'))).toBe('survive')
})
