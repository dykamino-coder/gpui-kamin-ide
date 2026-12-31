import { expect, it } from 'vitest'
import { escapeRegex } from '../escape-regex'

it('matches exactly the text, whatever signs it holds', () => {
  const text = 'a.b*c+(d)[e]{f}^$|?\\'
  const only = new RegExp(`^${escapeRegex(text)}$`)
  expect(only.test(text)).toBe(true)
  expect(only.test(text.replace('.', 'x'))).toBe(false)
})
