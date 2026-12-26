import { expect, it } from 'vitest'
import core from 'highlight.js/lib/core'
import { renderMarkdown } from './render-markdown'

// Apart from code-languages.test.ts: that one loads the whole common set into
// the one copy of the library.
it('describes a language, and what can stand inside it, when a block names it', () => {
  expect(core.listLanguages()).toEqual([])
  expect(renderMarkdown('```sql\nSELECT 1\n```')).toContain('hljs-keyword')
  expect(core.listLanguages()).toEqual(['sql'])
  const page = renderMarkdown('```html\n<style>a { color: red }</style><script>const a = 1</script>\n```')
  expect(page).toContain('hljs-attribute')
  expect(page).toContain('hljs-keyword')
  expect(core.listLanguages().sort()).toEqual(['css', 'graphql', 'javascript', 'sql', 'xml'])
})
