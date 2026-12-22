import { describe, it, expect, vi } from 'vitest'
import hljs from 'highlight.js/lib/common'
import { renderMarkdown } from './render-markdown'

/** Strip inline styles so assertions read as structure, not CSS. */
const html = (md: string): string => renderMarkdown(md).replace(/ style="[^"]*"/g, '')

it('evicts by source and markup length while keeping a frequently read message warm', () => {
  const highlight = vi.spyOn(hljs, 'highlight')
  const block = (id: string) => '```js\nconst marker = "' + id + '";\n```'
  try {
    const cold = renderMarkdown(block('oldest'))
    const hot = renderMarkdown(block('recent'))
    for (let i = 0; i < 8; i++) {
      renderMarkdown(i + ' ' + 'large answer '.repeat(6000))
      expect(renderMarkdown(block('recent'))).toBe(hot)
    }
    expect(highlight).toHaveBeenCalledTimes(2)
    expect(renderMarkdown(block('oldest'))).toBe(cold)
    expect(highlight).toHaveBeenCalledTimes(3)
  } finally {
    highlight.mockRestore()
  }
})

describe('renderMarkdown — lists', () => {
  it('does not put <br> between list items', () => {
    const out = html('**Осталось**:\n- one\n- two\n- three')
    expect(out).not.toMatch(/<\/li>\s*<br\s*\/?>/i)
    // Whitespace between items is fine; a <br> is not.
    expect(out).toMatch(/<ul><li>one<\/li>\s*<li>two<\/li>\s*<li>three<\/li><\/ul>/)
  })

  it('keeps a list out of the paragraph that introduces it', () => {
    // The <ul> used to open inside one <p> and close inside the NEXT one.
    const out = html('**Осталось**:\n- one\n- two\n\nafter')
    expect(out).not.toMatch(/<p[^>]*>[^<]*<ul/i)
    expect(out).not.toMatch(/<\/ul>\s*<\/p>/i)
    expect(out.indexOf('<ul>')).toBeGreaterThan(-1)
    expect(out.indexOf('</ul>')).toBeGreaterThan(out.indexOf('<ul>'))
  })

  it('treats 3-space indented bullets as list items, not prose', () => {
    // Models routinely indent sub-bullets by three; the old pattern matched
    // exactly two, so these rendered as literal "   - text" joined by <br>.
    const out = html('1. Backend:\n   - alpha\n   - beta')
    expect(out).toContain('<li>alpha</li>')
    expect(out).toContain('<li>beta</li>')
    expect(out).not.toContain('   - alpha')
  })

  it('separates consecutive numbered blocks that carry nested bullets', () => {
    const out = html('1. First:\n   - a\n\n2. Second:\n   - b')
    // Each numbered line is its own paragraph, each nested list its own <ul>.
    expect(out.match(/<ul>/g)).toHaveLength(2)
    expect(out).toMatch(/<p>1\. First:<\/p>/)
    expect(out).toMatch(/<p>2\. Second:<\/p>/)
    expect(out).not.toMatch(/<br\s*\/?>\s*<ul>/i)
  })

  it('closes the list before the following paragraph', () => {
    const out = html('- one\n- two\n\ntail text')
    expect(out).toMatch(/<\/ul>\s*<p>tail text<\/p>/)
  })
})

describe('renderMarkdown — text color', () => {
  it('lets list items and table cells inherit the message text color', () => {
    const out = renderMarkdown('- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    for (const tag of out.match(/<(?:ul|li|td)\b[^>]*>/g) ?? []) expect(tag).not.toMatch(/color:/)
    expect(out).toMatch(/<td\b/)
  })
})

describe('renderMarkdown — paragraphs', () => {
  it('keeps single newlines inside prose as hard breaks', () => {
    expect(html('line one\nline two')).toContain('line one<br>line two')
  })

  it('does not leave a <br> hanging before a block element', () => {
    expect(html('intro\n\n- item')).not.toMatch(/<br\s*\/?>\s*<ul/i)
  })
})

describe('renderMarkdown — fenced code blocks', () => {
  it('keeps unlabelled output literal and highlights an explicit language', () => {
    for (const label of ['', 'unregistered-format']) {
      const out = html('```' + label + '\nconst tag = "<b>";\n```')
      expect(out).toContain('const tag = &quot;&lt;b&gt;&quot;;')
      expect(out).not.toContain('hljs-keyword')
    }
    expect(html('```js\nconst tag = "hi";\n```')).toContain('hljs-keyword')
  })

  // The tag mask used `\x00` and stripped it from the text, which broke the
  // `\x00CODEBLOCKn\x00` placeholders: the chat showed "CODEBLOCK0".
  it('renders a fenced block next to inline code, bold and lists', () => {
    const out = html(
      'Скрипт повторяет логику `ClosedHandler`:\n\n```sql\nSELECT 1\nFROM t\n```\n\n- **Логин.** см. `lower(x)`',
    )
    expect(out).toContain('<pre class="hljs-block"')
    expect(out).not.toContain('CODEBLOCK')
    expect(out).toContain('<strong>Логин.</strong>')
  })
})

describe('renderMarkdown — attribute injection', () => {
  it('cannot break out of the href attribute via a quote in the URL', () => {
    // The URL patterns accept `"`, and the anchor interpolates the capture into
    // href="…" — so an unescaped quote injected an event handler into rendered
    // assistant text (which is fed to dangerouslySetInnerHTML).
    const out = renderMarkdown('[click](http://e/"onmouseover="alert(1))')
    // The payload may survive as inert TEXT inside the escaped value; what must
    // not happen is it becoming an attribute of the anchor.
    expect(out).not.toMatch(/<a[^>]*\sonmouseover\s*=/i)
    expect(out).toContain('&quot;onmouseover')
  })

  it('escapes quotes in a bare URL too', () => {
    const out = renderMarkdown('see http://e/"onfocus="alert(1) here')
    expect(out).not.toMatch(/<a[^>]*\sonfocus\s*=/i)
  })

  it('escapes quotes in plain prose', () => {
    expect(renderMarkdown('he said "hi"')).toContain('&quot;hi&quot;')
  })
})
