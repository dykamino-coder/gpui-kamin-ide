import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac } from 'node:crypto'
import { expect, it } from 'vitest'
import { normalizePrompt } from '@kamin/bridge-submissions'
import { contextBlocks, withContextBlock, withLeadingContextBlock, withoutContextBlocks } from '../engine/context-block'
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

const HISTORY =
  '\tif (x)\r\n\u202aC:\\a.txt a\u200bb cafe\u0301 \x1b[31mred\x1b[0m <pasted_content id="1">q</pasted_content id="1">'
const block = (text: string) => `<bridge-context>\n${text}\n</bridge-context>`

it('gives the hidden context the same form, so that its signature holds in the stored row', () => {
  const inner = withContextBlock(block(HISTORY), block('note\t1'))
  const sent = withContextBlock(withLeadingContextBlock('my\ttext', inner), block(HISTORY))
  const typed = typedText(sent)
  expect(withoutContextBlocks(typed)).toBe('my    text')
  expect(contextBlocks(typed).map((found) => contextBlocks(found.block).length)).toEqual([1, 0])
  expect(typed).not.toMatch(/[\t\r\x1b\u200b\u202a]|<\/?pasted_content/)
  expect(typedText(typed)).toBe(typed)
})

it.each([
  ['drops a joiner', (text: string) => text.replace('a\u200db', 'ab').replace('c\ufe0f', 'c')],
  ['keeps every one', (text: string) => text],
])('knows the hidden context after the CLI %s', (_name, store) => {
  const emoji = '\u{1f468}\u200d\u{1f469} \u2764\ufe0f'
  const sent = typedText(withContextBlock('mine', block(`a\u200db c\ufe0f ${emoji}`)))
  const stored = store(sent)
  expect(contextBlocks(`${stored}\n\nafter`)[0]?.block).toContain(`${emoji}\n</bridge-context>`)
  expect(withoutContextBlocks(stored)).toBe('mine')
  expect(withoutContextBlocks(stored.replace('b c', 'b d'))).not.toBe('mine')
})

it('still knows a block that an earlier version signed with its joiners', () => {
  const text = block('a\u200db')
  withContextBlock('', text) // makes the key
  const key = fs.readFileSync(path.join(os.homedir(), '.kamin-bridge', 'context-signing-key'))
  const hmac = createHmac('sha256', key).update(text).digest('hex')
  expect(withoutContextBlocks(`mine\n\n<!-- bridge-context hmac=${hmac} length=${text.length} -->\n${text}`)).toBe(
    'mine',
  )
})
