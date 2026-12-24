// INC-2026-0033: an answer meant to be copied as a prompt mixed prose, code,
// loose backticks and a table on one screen. The message behind that screenshot
// was not kept; these are the same constructs in one text, as valid Markdown and
// with the mistake a model makes most: a fence of three inside a fence of three.
import { expect, it } from 'vitest'
import { GrowingMarkdown, renderMarkdown } from './render-markdown'

const F = '```'
const LONG_PATH = `C:\\work\\project\\${'nested-folder\\'.repeat(20)}file_name.with.dots.test.ts`
const prompt = (outer: string) => [
  'Copy this prompt, `inline code` and ``a ` tick`` stay in the line:',
  '',
  `${outer}md`,
  'Fix `renderMarkdown` in <Viewer> & keep **stars** as they are.',
  `${F}ts`,
  'const a = `x < ${y}`',
  F,
  '| not | a table |',
  '|---|---|',
  outer,
  '',
  `The file is ${LONG_PATH} and nothing else.`,
  '',
  '| file | what |',
  '|---|---|',
  `| \`${LONG_PATH}\` | the \`viewer\` |`,
  '',
  'End of the answer.',
].join('\n')

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' }
const textOf = (html: string): string => html.replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|quot|#39|amp);/g, (e) => ENTITIES[e]!)
/** Without the inline styles, and without the colours a block gets once it is whole. */
const bare = (html: string): string => html.replace(/ style="[^"]*"/g, '').replace(/<span class="(?:hljs|language)-[^"]*">|<\/span>/g, '')
const count = (html: string, tag: string): number => html.split(`<${tag}`).length - 1

it('keeps a prompt with a fence inside a longer fence as one block, and the prose and the table around it', () => {
  const html = renderMarkdown(prompt('````'))
  const block = /<pre[\s\S]*?<\/pre>/.exec(html)![0]
  expect(count(html, 'pre')).toBe(1)
  expect(textOf(block)).toContain(prompt('````').split('\n').slice(3, 9).join('\n'))
  expect(count(html, 'table')).toBe(1)
  expect(bare(html)).toContain('<code>inline code</code> and <code>a ` tick</code>')
  expect(textOf(html).split(LONG_PATH)).toHaveLength(3)
  expect(html).not.toContain('<Viewer>')
})

it('a fence of three inside a fence of three ends the block there, as Markdown defines, and loses no text', () => {
  const html = renderMarkdown(prompt(F))
  const text = textOf(html)
  for (const words of ['Fix `renderMarkdown` in <Viewer> & keep **stars** as they are.', 'const a = `x < ${y}`', 'End of the answer.'])
    expect(text).toContain(words)
  expect(text.split(LONG_PATH).length).toBeGreaterThanOrEqual(2)
})

it.each(['````', F])('looks the same after every line while it is written, outer fence %s', (outer) => {
  const lines = prompt(outer).split('\n')
  const growing = new GrowingMarkdown()
  for (let i = 1; i <= lines.length; i++) {
    const text = lines.slice(0, i).join('\n') + '\n'
    expect(bare(growing.render(text).join(''))).toBe(bare(renderMarkdown(text)))
  }
})