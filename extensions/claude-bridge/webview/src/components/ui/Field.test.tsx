// @vitest-environment jsdom
// Direct controls and fields with an embedded action share the same labelling contract.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SettingsInput } from '../customize/settings/SettingsInput'
import { ChoiceInput, Field, Select, TextArea, TextInput } from './Field'

const root = document.createElement('div')
beforeEach(() => { document.body.append(root) })
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})

it('links a changing hint and error without discarding an external description', () => {
  function show(error?: string) {
    act(() => render(<Field required label="Name" hint="Use a short name" error={error}>
      <TextInput id="name" aria-describedby="external" />
    </Field>, root))
  }
  show()
  const input = root.querySelector('input')!
  const ids = input.getAttribute('aria-describedby')!.split(' ')
  expect(ids[0]).toBe('external')
  const message = () => document.getElementById(ids[1]!)?.textContent
  expect(message()).toBe('Use a short name')
  expect(input.getAttribute('aria-required')).toBe('true')
  expect(input.required).toBe(false)
  input.focus()
  show('Already in use')
  expect(document.activeElement).toBe(input)
  expect(message()).toBe('Already in use')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  show()
  expect(input.hasAttribute('aria-invalid')).toBe(false)
  expect(message()).toBe('Use a short name')
})

it('resolves each description beside its own native or shared control', () => {
  act(() => render(<>
    <Field label="Mode" hint="Choose"><Select /></Field>
    <Field label="Note" error="Missing"><TextArea /></Field>
    <Field label="Update" hint="Optional"><input type="checkbox" /></Field>
  </>, root))
  const descriptions = Array.from(root.querySelectorAll('label'), label =>
    document.getElementById(label.control!.getAttribute('aria-describedby')!)?.textContent)
  expect(descriptions).toEqual(['Choose', 'Missing', 'Optional'])
})

it('clears only the named setting and restores focus without submitting', () => {
  const change = vi.fn()
  const view = (readOnly = false) => act(() => render(
    <SettingsInput label="Account" labelHint="Local" value="Example" placeholder="" type="text"
      readOnly={readOnly} onChange={change} />, root))
  view()
  const control = root.querySelector('input')!
  expect(root.querySelector('label')?.control).toBe(control)
  const clear = root.querySelector('button')!
  expect(clear.type).toBe('button')
  expect(clear.getAttribute('aria-label')).toBe('Clear Account')
  clear.focus()
  act(() => clear.click())
  expect(change).toHaveBeenCalledExactlyOnceWith('')
  expect(document.activeElement).toBe(control)
  view(true)
  expect(root.querySelector('button')).toBeNull()
  expect(control.readOnly).toBe(true)
})

it('keeps a partial group distinct from a checked item and preserves its accessible name', () => {
  const change = vi.fn()
  function show(checked: boolean, mixed: boolean) {
    act(() => render(<Field label="All items" hint="Choose a group">
      <ChoiceInput mixed={mixed} checked={checked} onChange={event => change(event.currentTarget.checked)} />
    </Field>, root))
    return root.querySelector('input')!
  }
  const input = show(false, true)
  expect(input.indeterminate).toBe(true)
  expect(input.checked).toBe(false)
  expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('Choose a group')
  root.querySelector('label')!.click()
  expect(change).toHaveBeenCalledExactlyOnceWith(true)
  expect(show(true, false).indeterminate).toBe(false)
  expect(show(false, true).indeterminate).toBe(true)
  expect(show(false, false).indeterminate).toBe(false)
})

it('distinguishes an unanswered question from a clearable setting', () => {
  const edit = vi.fn()
  const choose = (prompt: boolean) => act(() => render(
    <Field label="Mode">
      <Select value="" onChange={e => edit(e.currentTarget.value)}
        options={[{ value: '', label: prompt ? 'Select…' : '—', disabled: prompt }, { value: 'yes', label: 'Allow' }, 'Other']} />
    </Field>, root))
  choose(true)
  const menu = root.querySelector('select')!
  expect(root.querySelector('label')!.control).toBe(menu)
  expect(menu.options[0].disabled).toBe(true)
  expect(menu.options[2].text).toBe('Other')
  menu.value = 'yes'
  menu.dispatchEvent(new Event('change', { bubbles: true }))
  expect(edit).toHaveBeenCalledWith('yes')
  menu.focus()
  choose(false)
  expect(document.activeElement).toBe(menu)
  expect(menu.options[0].disabled).toBe(false)
  expect(menu.options[0].value).toBe('')
  expect(menu.options[0].text).toBe('—')
})
