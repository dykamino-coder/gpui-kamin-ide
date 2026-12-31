// @vitest-environment jsdom
// Choosing a form value uses the same keys as chat menus, without submitting the form.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FormSelect } from './FormSelect'

const root = document.createElement('div')
const options = ['Local', 'Remote', 'Automatic'].map(label => ({ label, value: label }))
const change = vi.fn()
let trigger: HTMLButtonElement

beforeEach(() => {
  document.body.append(root)
  act(() => render(
    <FormSelect label="Where" hint="Choose a host" options={options} value="Remote" onChange={change} />,
    root,
  ))
  trigger = root.querySelector('button')!
  trigger.focus()
  act(() => trigger.click())
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  change.mockClear()
})

function press(key: string, shiftKey = false) {
  for (const type of ['keydown', 'keyup']) {
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, shiftKey, bubbles: true, cancelable: true }))
    })
  }
}

it('describes its value and lets Escape cancel an exploration without selecting', () => {
  expect(root.querySelector('label')?.control).toBe(trigger)
  expect(trigger.getAttribute('aria-label')).toBe('Where, Remote')
  expect(document.getElementById(trigger.getAttribute('aria-describedby')!)?.textContent).toBe('Choose a host')
  const choices = root.querySelectorAll('[role="menuitemradio"]')
  expect(document.activeElement).toBe(choices[0])
  expect(choices[1]?.getAttribute('aria-checked')).toBe('true')
  press('Tab', true)
  expect(document.activeElement).toBe(choices[2])
  press('ArrowDown')
  expect(document.activeElement).toBe(choices[0])
  press('End')
  press('ArrowUp')
  expect(document.activeElement).toBe(choices[1])
  press('Escape')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)
  expect(change).not.toHaveBeenCalled()
})

it.each(['Enter', ' '])('accepts one option on %j and returns to the trigger', key => {
  press('End')
  press(key)
  expect(change).toHaveBeenCalledExactlyOnceWith('Automatic')
  expect(root.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})
