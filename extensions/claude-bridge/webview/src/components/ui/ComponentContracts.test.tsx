// @vitest-environment jsdom
// The page, header and nested row use the same native button contract.
import { render } from 'preact'
import { afterEach, expect, it, vi } from 'vitest'
import { Button } from './Button'
import { Field, Select, TextInput } from './Field'
import button from '@kamin/bridge-ui/Button.module.css'
import field from '@kamin/bridge-ui/Field.module.css'

const root = document.createElement('div')
afterEach(() => render(null, root))

it('passes the actual click to the row action and preserves its own tooltip', () => {
  const row = vi.fn()
  const action = vi.fn()
  render(<div onClick={row}>
    <Button size="icon" aria-label="Remove" data-tooltip="Remove file" icon="fa-trash"
      onClick={event => { event.stopPropagation(); action(event.currentTarget) }} />
  </div>, root)
  const el = root.querySelector('button')!
  el.click()
  expect(row).not.toHaveBeenCalled()
  expect(action).toHaveBeenCalledWith(el)
  expect(el.dataset.tooltip).toBe('Remove file')
  expect(el.classList.contains(button.iconButton!)).toBe(true)
})

it('leaves special geometry to its caller and keeps the disabled state', () => {
  const click = vi.fn()
  render(<Button size="bare" disabled class="special" onClick={click}>Disabled</Button>, root)
  const el = root.querySelector('button')!
  el.click()
  expect(click).not.toHaveBeenCalled()
  expect(el.classList.contains(button.btn!)).toBe(false)
  expect(el.classList.contains('special')).toBe(true)
})

it('binds both native and shared compact controls without leaking layout props', () => {
  render(<div>
    <Field label="Server"><TextInput compact /></Field>
    <Field label="Mode"><Select compact /></Field>
    <Field label="File"><input id="file" /></Field>
  </div>, root)
  const controls = [...root.querySelectorAll('input, select')]
  expect([...root.querySelectorAll('label')].map(label => label.control)).toEqual(controls)
  expect(root.querySelectorAll('[compact]')).toHaveLength(0)
  expect(controls.filter(el => el.classList.contains(field.compact!))).toHaveLength(2)
})
