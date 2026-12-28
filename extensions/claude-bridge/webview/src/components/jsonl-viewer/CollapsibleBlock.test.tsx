// @vitest-environment jsdom
// A folded block of context: open, it holds every word of its text.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { CliXmlContent } from './CliXmlContent'

it.each(['system-reminder', 'claude-mem-context', 'env'])('shows the whole text of <%s> once it is opened', (tag) => {
  const root = document.createElement('div')
  const said = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n')
  act(() => render(<CliXmlContent text={`<${tag}>${said}</${tag}>`} />, root))
  const head = root.querySelector('button')!
  expect(root.textContent).not.toContain('line 0')
  expect(head.getAttribute('aria-expanded')).toBe('false')
  act(() => head.click())
  expect(head.getAttribute('aria-expanded')).toBe('true')
  expect(root.querySelector('[role="region"]')!.textContent).toBe(said)
  act(() => render(null, root))
})