import { describe, expect, it, vi } from 'vitest'
import hljs from 'highlight.js/lib/common'
import { renderMarkdown } from './render-markdown'

describe('markdown work budget', () => {
  it('keeps unlabelled and unknown fences escaped without scanning every grammar', () => {
    const auto = vi.spyOn(hljs, 'highlightAuto')
    for (const language of ['', 'unknown-language']) {
      expect(renderMarkdown('```' + language + '\n<sample>&\n```')).toContain('&lt;sample&gt;&amp;')
    }
    expect(auto).not.toHaveBeenCalled()
    auto.mockRestore()
  })

  it('keeps large code complete without synchronous grammar work', () => {
    const highlight = vi.spyOn(hljs, 'highlight')
    const code = 'const text = "<sample>";\n'.repeat(1000)
    const rendered = renderMarkdown('```javascript\n' + code + '```')
    expect(rendered).toContain(code.trimEnd().replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'))
    expect(highlight).not.toHaveBeenCalled()
    highlight.mockRestore()
  })

  it('still highlights short fences with an explicit supported language', () => {
    expect(renderMarkdown('```javascript\nconst smallBudgetExample = 3;\n```')).toContain('hljs-keyword')
  })
})
