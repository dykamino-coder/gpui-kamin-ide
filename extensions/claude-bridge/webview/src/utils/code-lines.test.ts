import { expect, it } from 'vitest'
import { groupCodeLines } from './code-lines'
import { highlightCode } from './code-languages'

const open = '<span style="display:inline-block;vertical-align:top">'
const close = '</span>'

it('keeps highlighting, blank lines and every character across layout groups', () => {
  const source = [
    ...Array.from({ length: 30 }, (_, i) => `const station${i} = "<span>&";`),
    '/* one comment', '   across the boundary', '   with </span> inside it */',
    ...Array.from({ length: 140 }, (_, i) => i % 5 ? `const station${i} = "sun";  ` : ''),
    'end()',
  ].join('\n')
  const html = highlightCode(source, 'typescript')!
  const groups = groupCodeLines(html).split(close + '\n' + open)
  expect(groups.length).toBeGreaterThan(3)
  expect(groups[0]).toContain('&lt;/span&gt; inside it */</span>')
  expect(groups.join('\n')).toBe(open + html + close)
  for (const part of groups) expect(part.endsWith('\n')).toBe(false)
})

it('leaves short blocks, plain logs and a single long token alone', () => {
  for (const source of ['const i = 1', 'log\n'.repeat(5000), '/*' + 'line\n'.repeat(2000) + '*/']) {
    const html = highlightCode(source, 'js')!
    expect(groupCodeLines(html)).toBe(html)
  }
})
