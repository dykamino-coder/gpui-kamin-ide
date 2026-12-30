// @vitest-environment jsdom
// The settings row and the icon in the dashboard have the same activation semantics.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { switchButton } from '@kamin/bridge-ui/switch'
import { Switch } from './Switch'

const root = document.createElement('div')
const change = vi.fn()
beforeEach(() => { document.body.append(root) })
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  change.mockClear()
})

it('separates names from help and keeps one tab stop for the full row', () => {
  act(() => render(<>
    <Switch checked={false} onChange={change} label="Read" description="Request access" />
    <Switch checked onChange={change} inline label="Write" disabled />
  </>, root))
  const [read, write] = Array.from(root.querySelectorAll<HTMLButtonElement>('[role=switch]'))
  const text = (node: HTMLElement, attr: string) => document.getElementById(node.getAttribute(attr)!)?.textContent
  expect(text(read!, 'aria-labelledby')).toBe('Read')
  expect(text(read!, 'aria-describedby')).toBe('Request access')
  expect(text(write!, 'aria-labelledby')).toBe('Write')
  expect(write!.hasAttribute('aria-describedby')).toBe(false)
  expect(root.querySelectorAll('button:enabled,[tabindex="0"]')).toHaveLength(1)
  write!.click()
  expect(change).not.toHaveBeenCalled()
  read!.lastElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(change).toHaveBeenCalledExactlyOnceWith(true)
  expect(read!.getAttribute('aria-checked')).toBe('false')
})

it('leaves native Enter and Space activation alone and waits for the model to commit', () => {
  function view(checked: boolean, busy: boolean) {
    act(() => render(<button {...switchButton(checked, busy ? 'saving' : false, change)} aria-label="Access" />, root))
    return root.querySelector('button')!
  }
  const toggle = view(true, false)
  expect(toggle.type).toBe('button')
  expect(toggle.getAttribute('role')).toBe('switch')
  for (const key of ['Enter', ' ']) {
    expect(toggle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))).toBe(true)
  }
  expect(change).not.toHaveBeenCalled()
  toggle.focus()
  toggle.click()
  const pending = view(true, true)
  expect(pending.disabled).toBe(false)
  expect(pending.getAttribute('aria-disabled')).toBe('true')
  expect(pending.getAttribute('aria-busy')).toBe('true')
  expect(pending.getAttribute('aria-checked')).toBe('true')
  pending.click()
  expect(change).toHaveBeenCalledExactlyOnceWith(false)
  expect(view(false, false).getAttribute('aria-checked')).toBe('false')
  expect(document.activeElement).toBe(toggle)
  expect(toggle.hasAttribute('aria-disabled')).toBe(false)
  expect(toggle.hasAttribute('aria-busy')).toBe(false)
})
