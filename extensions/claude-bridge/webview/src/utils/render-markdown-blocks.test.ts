import { describe, expect, it } from 'vitest'
import { GrowingMarkdown, renderMarkdown } from './render-markdown'

const bare = (html: string): string =>
  html
    .replace(/<button[\s\S]*?<\/button>/g, '')
    .replace(/ style="[^"]*"/g, '')
    .replace(/<span class="hljs-[^"]*">|<\/span>/g, '')
const html = (md: string): string => bare(renderMarkdown(md, { workspaceLinks: true }))
const code = (lang: string, text: string): string =>
  `<pre class="hljs-block"><div class="hljs-header"><span>${lang}</div><code class="hljs">${text}</code></pre>`
const F = '```'

describe('code blocks', () => {
  it.each(['c#', 'c++', 'objective-c', 'shell-session'])('reads the whole name of %s', (lang) => {
    expect(html(`${F}${lang}\nint a;\n${F}`)).toBe(code(lang, 'int a;'))
  })
  it('keeps a block inside a longer fence, a tilde fence and an unfinished one', () => {
    expect(html(`${F}\`md\n${F}js\nlet a\n${F}\n${F}\``)).toBe(code('md', `${F}js\nlet a\n${F}`))
    expect(html('~~~js\nlet a\n~~~')).toBe(code('js', 'let a'))
    expect(html(`text\n${F}js\nlet a = 1 < 2`)).toBe(`<p>text</p>${code('js', 'let a = 1 &lt; 2')}`)
    expect(html(`${F}ts title="a.ts"\nlet a\n${F}`)).toBe(code('ts', 'let a'))
  })
})

describe('text that is not a mark', () => {
  it.each([
    ['2 * 3 * 4', '<p>2 * 3 * 4</p>'],
    ['~5 MB or ~7 MB', '<p>~5 MB or ~7 MB</p>'],
    ['C:\\Users\\me\\.claude\\-x and C:\\a_b\\c_d', '<p>C:\\Users\\me\\.claude\\-x and C:\\a_b\\c_d</p>'],
    ['[x](javascript:alert(1)) [y](//host/a)', '<p>[x](javascript:alert(1)) [y](//host/a)</p>'],
    ['<b>x</b> <!-- c -->', '<p>&lt;b&gt;x&lt;/b&gt; &lt;!-- c --&gt;</p>'],
  ])('%s', (md, expected) => expect(html(md)).toBe(expected))

  it('shows an answer that starts with a rule, and hides only the header of a file', () => {
    const md = '---\nname: a\n---\nbody'
    expect(html(md)).toContain('name: a')
    expect(renderMarkdown(md, { document: true })).not.toContain('name: a')
  })
  it('never hides a long text', () => {
    expect(html('word '.repeat(30_000))).toContain('word word')
    expect(html('1. '.repeat(20_000) + 'end')).toContain('end')
  }, 20_000)
})

describe('marks', () => {
  it.each([
    ['_a_ __b__ ~~c~~', '<p><em>a</em> <strong>b</strong> <del>c</del></p>'],
    ['**Итог:**готово, `**`x**', '<p><strong>Итог:</strong>готово, <code>**</code>x**</p>'],
    ['- [ ] a\n- [x] b', '<ul><li><input type="checkbox" disabled>a</li><li><input type="checkbox" disabled checked>b</li></ul>'],
    ['##### five', '<h5>five</h5>'],
    ['| a |\n|---|\n| `x\\|y` |', '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td><code>x|y</code></td></tr></tbody></table>'],
  ])('%s', (md, expected) => expect(html(md)).toBe(expected))

  it('links a national domain, a picture and a file named from the root of the project', () => {
    expect(html('см. https://пример.рф/путь.')).toBe(
      '<p>см. <a data-ext-link href="https://пример.рф/путь" title="https://пример.рф/путь">https://пример.рф/путь</a>.</p>',
    )
    expect(html('www.example.com')).toContain('href="https://www.example.com"')
    expect(html('![pic](https://e.com/a.png)')).toContain('href="https://e.com/a.png"')
    expect(html('[a.ts](src/a.ts:12)')).toBe(
      '<p><a href="#" data-workspace-location="src/a.ts:12" class="workspace-location">a.ts</a></p>',
    )
    expect(html('[a](C:/a b/c.ts:3)')).toContain('data-workspace-location="C:/a b/c.ts:3"')
    expect(bare(renderMarkdown('[a.ts](src/a.ts:12)'))).toBe('<p><span title="src/a.ts:12">a.ts</p>')
  })
})

describe('an answer that is being written', () => {
  const answer = [
    'Intro **bold**', '', '- one', '- two', '', '  more of two', 'lazy', '', '| a | b |', '|---|---|', '| 1 | 2 |', 'after',
    '', '> quote', '> - in', '', `${F}text`, 'a', '', '# not a title', F, '', 'Title', '---', '', '1. x', '', '   y', '', '2. z', '', 'end', '',
  ]
  it('is the same after every line as the text drawn at once', () => {
    const growing = new GrowingMarkdown()
    for (let i = 1; i <= answer.length; i++) {
      const text = answer.slice(0, i).join('\n') + '\n'
      expect(growing.render(text, { workspaceLinks: true }).join('')).toBe(renderMarkdown(text, { workspaceLinks: true }))
    }
  })
  it('starts over when the text was replaced', () => {
    const growing = new GrowingMarkdown()
    growing.render('a\n\nb\n\nc\n\nd\n')
    expect(growing.render('x\n\ny\n').join('')).toBe(renderMarkdown('x\n\ny\n'))
  })
  it('does not grow a code line for a closing fence arriving in pieces', () => {
    const growing = new GrowingMarkdown()
    const code = F + 'text\nexample\n'
    const draw = (piece: string) => growing.render(code + piece).join('')
    expect(draw(F.slice(0, 1))).toBe(draw(''))
    expect(draw(F.slice(0, 2))).toBe(draw(''))
    expect(draw(F.slice(0, 2) + 'literal')).toContain('literal')
    for (const tail of ['\n\n1.', '\n\n1. First', '\n\n1. First\n2. Second']) {
      expect(draw(F + tail)).toBe(renderMarkdown(code + F + tail))
    }
  })

  it.each([F, '~~~'])('waits for indented fences, even within lists (%s)', fence => {
    for (const start of ['', '- Nested\n  ']) {
      const growing = new GrowingMarkdown()
      const code = start + fence + 'text\n  line\n'
      const before = growing.render(code)
      for (const prefix of [' ', '  ', '  ' + fence[0], '  ' + fence.slice(0, 2)]) {
        expect(growing.render(code + prefix)).toEqual(before)
      }
      const closed = code + '  ' + fence
      expect(growing.render(closed).join('')).toBe(renderMarkdown(closed))
    }
  })

  it('keeps a loose list together when the number arrives before the period', () => {
    const growing = new GrowingMarkdown()
    const first = '1. First\n\n'
    expect(growing.render(first + '2').join('')).toBe(renderMarkdown(first))
    const answer = first + '2. **Second**\n\n3. Third\n' + F + 'js\nlet a = 1\n' + F
    for (let i = first.length + 1; i < answer.length; i++) growing.render(answer.slice(0, i))
    expect(growing.render(answer).join('')).toBe(renderMarkdown(answer))
    expect(growing.render(first + '2026 was a good year.').join('')).toBe(renderMarkdown(first + '2026 was a good year.'))
  })

  it('highlights a block once, when it is whole', () => {
    const growing = new GrowingMarkdown()
    expect(growing.render(`${F}js\nconst a = 1\n`).join('')).not.toContain('hljs-keyword')
    expect(growing.render(`${F}js\nconst a = 1\n${F}\n`).join('')).toContain('hljs-keyword')
  })
})

describe('provisional Markdown stays out of the layout', () => {
  it.each([
    ['> ', F], ['> > ', F + '`'], ['', F + '`'], ['', '~~~~~'], ['  ', '~~~~'],
  ])('waits for the entire closing line in "%s" with %s', (prefix, fence) => {
    const growing = new GrowingMarkdown()
    const code = prefix + fence + 'js\n' + prefix + 'const a = 1\n'
    const before = growing.render(code)
    for (let i = 0; i < fence.length; i++) expect(growing.render(code + prefix + fence.slice(0, i))).toEqual(before)
    const closed = code + prefix + fence
    expect(growing.render(closed).join('')).toBe(renderMarkdown(closed))
  })

  it('restores a literal on divergence and on stopping', () => {
    const growing = new GrowingMarkdown()
    const list = '1. First\n2. Second\n\n'
    for (const dash of ['-', '--']) expect(growing.render(list + dash).join('')).toBe(renderMarkdown(list))
    for (const end of ['---', '--flag', '- item']) {
      expect(growing.render(list + end).join('')).toBe(renderMarkdown(list + end))
    }
    expect(renderMarkdown(list + '--')).toContain('--')
  })

  it('waits for the destination, keeping the label visible and code literal', () => {
    const growing = new GrowingMarkdown()
    const link = 'Please see [my source](https://example.org/' + 'abc/'.repeat(55) + '(source)'
    const closed = link + ') for details.'
    expect(growing.render(link).join('')).toBe(renderMarkdown('Please see my source'))
    expect(growing.render(closed).join('')).toBe(renderMarkdown(closed))
    expect(growing.render(link + '\n').join('')).toBe(renderMarkdown(link + '\n'))
    expect(growing.render(F + 'text\n' + link).join('')).toContain('abc/')
    expect(growing.render('`[a](b`').join('')).toBe(renderMarkdown('`[a](b`'))
  })
})

describe('an unfinished link on a single line', () => {
  it.each(['no l', 'no link here, this whole sentence must show up', 'ref "title" x', '<path with spaces>words'])(
    'releases prose immediately at %s', tail => {
      const growing = new GrowingMarkdown()
      const start = 'Keep [x]('
      expect(growing.render(start).join('')).toBe(renderMarkdown('Keep x'))
      expect(growing.render(start + tail).join('')).toBe(renderMarkdown(start + tail))
    },
  )

  it.each(['ref (title)', 'ref "a \\"quote\\""', "ref 'title'", '<a b>', 'abc/(part)', 'C:/My Files/a.ts'])(
    'keeps the label through every valid prefix of %s', tail => {
      const growing = new GrowingMarkdown()
      const options = { workspaceLinks: true }
      const start = 'Keep [x]('
      for (let i = 0; i <= tail.length; i++) {
        expect(growing.render(start + tail.slice(0, i), options).join('')).toBe(renderMarkdown('Keep x'))
      }
      const complete = start + tail + ')'
      expect(growing.render(complete, options).join('')).toBe(renderMarkdown(complete, options))
    },
  )
})
