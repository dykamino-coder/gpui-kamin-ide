// Inspect native form semantics without submitting anything or loading services.
import { it, expect, vi } from 'vitest'
import { FormField } from './FormField'

function parts(props: Parameters<typeof FormField>[0]) {
  const row = FormField(props)
  const [label, control, error] = row.props.children
  expect(label.props.for).toBe(control.props.id)
  expect(label.props.children).toBe(props.label)
  return { control, error }
}

it('links help, then the validation error, to the same editable value', () => {
  const common = { id: 'source', label: 'Source', onEdit: vi.fn(), value: 'abc', describe: 'help' }
  const { control } = parts({ ...common, type: 'url', dirty: true })
  expect(control.type).toBe('input')
  expect(control.props['data-dirty']).toBe(true)
  expect(control.props['aria-describedby']).toBe('help')
  control.props.onInput({ currentTarget: { value: 'next' } })
  expect(common.onEdit).toHaveBeenCalledExactlyOnceWith('next')
  const broken = parts({ ...common, type: 'url', error: 'Choose a source' })
  expect(broken.control.props['aria-invalid']).toBe(true)
  expect(broken.control.props['aria-describedby']).toBe(broken.error.props.id)
  expect(broken.error.props.role).toBe('alert')
})

it('preserves native focus, completion and change events', () => {
  const common = { id: 'example', label: 'Choice', onEdit: vi.fn(), value: 'A' }
  const text = parts({ ...common, autoFocus: true, autoComplete: 'off', required: true })
  expect(text.control.props.autoFocus).toBe(true)
  expect(text.control.props.autoComplete).toBe('off')
  expect(text.control.props['aria-required']).toBe(true)
  const area = parts({ ...common, type: 'textarea', rows: 4, disabled: true })
  expect(area.control.type).toBe('textarea')
  expect(area.control.props.rows).toBe(4)
  expect(area.control.props.disabled).toBe(true)
  const menu = parts({ ...common, type: 'select', options: ['A', 'B'] })
  expect(menu.control.type).toBe('select')
  expect(menu.control.props.children).toHaveLength(2)
  menu.control.props.onChange({ currentTarget: { value: 'B' } })
  expect(common.onEdit).toHaveBeenCalledExactlyOnceWith('B')
})
