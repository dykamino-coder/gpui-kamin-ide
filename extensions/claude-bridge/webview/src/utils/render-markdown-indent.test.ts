// A list's last marker can be wider than the first. Keep each nesting level independent.
import { expect, it } from 'vitest'
import { renderMarkdown } from './render-markdown'

it.each([
  ['148. First', '148', '3ch'],
  ['99. One\n100. Two', '99', '3ch'],
  ['999. One\n1000. Two', '999', '4ch'],
  ['123456. Large', '123456', '6ch'],
])('reserves all the digits in %s', (source, start, digits) => {
  const html = renderMarkdown(source)
  expect(html).toContain('start="' + start + '"')
  expect(html).toContain('padding-inline-start:calc(' + digits + ' + 1em)')
})
