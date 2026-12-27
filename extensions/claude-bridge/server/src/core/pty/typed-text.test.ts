import { expect, it } from 'vitest'
import { normalizePrompt } from '@kamin/bridge-submissions'
import { typedText } from './typed-text'

/** Sent to the composer of Claude Code 2.1.354, and what its transcript stored. */
it.each([
  ['colour codes', 'a\x1b[31mred\x1b[0m b', 'ared b'],
  ['a title code', 'x\x1b]0;t\x07 y', 'x y'],
  ['control codes', 'a\x01b\x07c\x7f', 'abc'],
  ['8-bit codes', 'x\x9b31my \x80\x84\x9f', 'xy '],
  ['every row break', 'a\r\nb\rc\vd\fe\x85f\u2028g\u2029h', 'a\nb\nc\nd\ne\nf\ng\nh'],
  ['a tab', 'x\ty', 'x    y'],
  ['characters without a width', '\ufeffa\u200bb\u00adc\u2060d', 'abcd'],
  ['a path copied from the properties of a file', '\u202aC:\\Users\\x\\a.txt', 'C:\\Users\\x\\a.txt'],
  ['direction marks', 'abc \u200e\u200f\u061c\u2066def\u2069', 'abc def'],
  ['letters of several code points', 'e\u0301 \u1112\u1161\u11ab \u0438\u0306', '\u00e9 \ud55c \u0439'],
  ['half of a surrogate pair', 'a\ud800b', 'a\ufffdb'],
  ['a flag of tag characters', '\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}', '\u{1f3f4}'],
])('gives %s the form in which the CLI stores it', (_name, sent, stored) => {
  expect(typedText(sent)).toBe(stored)
  expect(typedText(stored)).toBe(stored)
})

it('cannot end the paste it goes into', () => {
  expect(typedText('a\x1b[201~\rrm -rf x')).toBe('a\nrm -rf x')
})

it('keeps joiners and selectors, which the CLI drops only at some letters', () => {
  const family = '\u{1f468}\u200d\u{1f469} \u2764\ufe0f \u0645\u06cc\u200c\u062e'
  expect(typedText(family)).toBe(family)
  expect(normalizePrompt('a\u200db \u2764\ufe0f')).toBe(normalizePrompt('ab \u2764'))
})

it('knows the stored row of a text with a paste tag of its own', () => {
  const sent = '<pasted_content id="aa11">\nq\nw\n</pasted_content id="aa11">\nafter'
  const stored = `\n\n<pasted_content id="5f92">\n${sent.replace(/<(\/?p)/g, '<\\$1')}\n</pasted_content id="5f92">\n`
  expect(normalizePrompt(stored)).toBe(normalizePrompt(sent))
})
