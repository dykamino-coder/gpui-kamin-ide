import { expect, it } from 'vitest'
import { ConsoleContext } from './console-context'

const header = '<!-- bridge-context hmac=' + 'a'.repeat(64) + ' length=90 -->\r\n  '
const block = header + '<bridge-context>\r\n  hidden <bridge-context>nested</bridge-context>\r\n  </bridge-context>'

it('hides old terminal history at every split of a marker, its nested transcript and its end', () => {
  const text = '❯ hello\r\n  ' + block + 'there' + block + '\x1b[0m'
  for (let at = 0; at <= text.length; at++) {
    const filter = new ConsoleContext()
    expect(filter.read(text.slice(0, at), true) + filter.read(text.slice(at), true)).toBe('❯ hello\r\n  there\x1b[0m')
    expect(filter.incomplete).toBe(false)
  }
  const filter = new ConsoleContext()
  expect([...text].map(c => filter.read(c, true)).join('')).toBe('❯ hello\r\n  there\x1b[0m')
})

it('echoes interactive text immediately and leaves user tags alone', () => {
  const filter = new ConsoleContext()
  expect(filter.read('less <', false)).toBe('less <')
  expect(filter.read('<bridge-context>example</bridge-context>', true)).toBe('<bridge-context>example</bridge-context>')
  expect(filter.read(block + 'ok', false)).toBe('ok')
})
