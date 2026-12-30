// @vitest-environment jsdom
// Check real Button semantics and pointer travel on grouped vertical lists.
import { render } from 'preact'
import { expect, it, vi } from 'vitest'
import { Choice, Choices } from './Choices'

it('moves focus without selecting another chat setting and skips unavailable rows', () => {
  const root = document.body.appendChild(document.createElement('div'))
  const commit = vi.fn()
  try {
    render(<Choices vertical label="Skills">
      <Choice chosen onClick={commit}>One</Choice>
      <Choice chosen={false} disabled>Two</Choice>
      <Choice chosen={false} onClick={commit}><span>Three</span></Choice>
    </Choices>, root)
    const [first, , last] = [...root.querySelectorAll('button')] as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    const arrow = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }))
    first.focus()
    arrow('ArrowDown')
    expect(document.activeElement).toBe(last)
    expect(first.getAttribute('aria-pressed')).toBe('true')
    arrow('ArrowUp')
    expect(document.activeElement).toBe(first)
    expect(commit).not.toHaveBeenCalled()
    last.getBoundingClientRect = () => new DOMRect(0, 100, 180, 32)
    last.firstChild!.dispatchEvent(new Event('pointerover', { bubbles: true }))
    const [pointer, selection] = [...root.querySelectorAll('i')] as [HTMLElement, HTMLElement]
    expect(pointer.style.transform).toContain('100px')
    expect(selection.style.transform).not.toContain('100px')
    last.click()
    expect(commit).toHaveBeenCalledOnce()
  } finally {
    render(null, root)
    root.remove()
  }
})
