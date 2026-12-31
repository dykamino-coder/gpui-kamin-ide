// @vitest-environment jsdom
// The page, header and nested row use the same native button contract.
import { render } from 'preact'
import { afterEach, expect, it, vi } from 'vitest'
import { Modal } from './Modal'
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

it('keeps mixed selection native, restores focus and separates dialog actions from dismissal', () => {
  const close = vi.fn()
  const parent = vi.fn()
  const trigger = document.createElement('button')
  document.body.append(trigger, root)
  trigger.focus()
  try {
    render(<div onClick={parent}>
      <Modal title="Settings" onClose={close} footer={<button>Save</button>}>
        <Field label="All"><input type="checkbox" ref={box => { if (box) box.indeterminate = true }} /></Field>
      </Modal>
    </div>, root)
    const dialog = root.querySelector<HTMLElement>('[role="dialog"]')!
    expect(document.activeElement).toBe(dialog)
    expect(dialog.getAttribute('aria-label')).toBe('Settings')
    const box = dialog.querySelector('input')!
    expect(box.classList.contains(field.checkbox!)).toBe(true)
    expect(box.indeterminate).toBe(true)
    box.click()
    expect(box.indeterminate).toBe(false)
    expect(close).not.toHaveBeenCalled()
    dialog.parentElement!.click()
    expect(close).toHaveBeenCalledTimes(1)
    expect(parent).not.toHaveBeenCalled()
    render(null, root)
    expect(document.activeElement).toBe(trigger)
  } finally {
    trigger.remove()
    root.remove()
  }
})

it('names icon actions without replacing a supplied accessible name', () => {
  render(<div>
    <Button size="icon" icon="fa-copy" title="Copy message" />
    <Button size="icon" aria-label="Save file" title="More about saving" />
    <Button size="icon" aria-labelledby="save" title="More about saving" />
    <Button title="Additional information">Export</Button>
  </div>, root)
  expect(Array.from(root.querySelectorAll('button'), b => b.getAttribute('aria-label')))
    .toEqual(['Copy message', 'Save file', null, null])
})

it('uses native non-submit actions with the shared disabled state in a header', () => {
  const click = vi.fn()
  render(<form>
    <Button headerLabel="Reload" disabled onClick={click} />
    <Button type="submit" variant="primary">Save</Button>
  </form>, root)
  const [reload, save] = root.querySelectorAll('button')
  expect(reload!.type).toBe('button')
  expect(save!.type).toBe('submit')
  expect(reload!.classList.contains(button.bare!)).toBe(true)
  expect(reload!.disabled).toBe(true)
  reload!.click()
  expect(click).not.toHaveBeenCalled()
})
