// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { useRef } from 'preact/hooks'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../../signals/tabs'
import { useAutoFocusOnTabSwitch } from './useAutoFocusOnTabSwitch'

let textarea: HTMLTextAreaElement
function Probe({ tabId }: { tabId: string }) {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  ref.current = textarea
  useAutoFocusOnTabSwitch(tabId, ref)
  return null
}

let root: HTMLDivElement
let other: HTMLInputElement
beforeEach(() => {
  vi.useFakeTimers()
  root = document.createElement('div')
  textarea = document.createElement('textarea')
  other = document.createElement('input')
  document.body.append(root, textarea, other)
})
afterEach(() => {
  act(() => render(null, root))
  root.remove(); textarea.remove(); other.remove()
  activeTabId.value = null
  vi.useRealTimers()
})

it('focuses the composer once it becomes ready after a switch', () => {
  textarea.disabled = true
  activeTabId.value = 'a'
  act(() => render(<Probe tabId="a" />, root))
  vi.advanceTimersByTime(100)
  textarea.disabled = false
  vi.advanceTimersByTime(500)
  expect(document.activeElement).toBe(textarea)
})

it('a control the user chose while the composer was still disabled keeps the focus', () => {
  textarea.disabled = true
  activeTabId.value = 'a'
  act(() => render(<Probe tabId="a" />, root))
  vi.advanceTimersByTime(10)
  other.focus()
  textarea.disabled = false
  vi.advanceTimersByTime(600)
  expect(document.activeElement).toBe(other)
})
