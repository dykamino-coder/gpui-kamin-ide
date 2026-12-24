import { expect, it } from 'vitest'
import { filterLines } from './output-filter'

it('keeps the matching lines', () => {
  expect(filterLines('one\ntwo\nthree', '^t')).toEqual({ text: 'two\nthree' })
  expect(filterLines('one', 'x')).toEqual({ text: '' })
})

it('shows everything and says why when the pattern is invalid', () => {
  expect(filterLines('one\ntwo', '(')).toEqual({ text: 'one\ntwo', note: expect.stringContaining('not a valid') })
})

it('stops a pattern that backtracks without end', () => {
  const text = 'ab'.repeat(50_000)
  const started = performance.now()
  expect(filterLines(text, 'a.*b.*c')).toEqual({ text, note: expect.stringContaining('too long') })
  expect(performance.now() - started).toBeLessThan(4000)
})