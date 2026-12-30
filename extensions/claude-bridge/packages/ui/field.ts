// Native fields and their validation attributes in the browser and embedded pages.
import styles from './Field.module.css'

export function domInput(page: Document, label: string, type: 'text' | 'file'): HTMLInputElement {
  const input = page.createElement('input')
  input.type = type
  input.className = styles.input
  input.setAttribute('aria-label', label)
  return input
}

// Place validation on the focus target, including custom menu triggers.
// aria-required describes the field. The caller owns the submit policy.
export interface FieldBinding {
  id: string
  'aria-describedby'?: string
  'aria-required'?: true
  'aria-invalid'?: true
}

export function bindField(id: string, options: {
  message?: string
  required?: boolean
  invalid?: boolean
}): FieldBinding {
  const binding: FieldBinding = { id }
  if (options.message) binding['aria-describedby'] = options.message
  if (options.required) binding['aria-required'] = true
  if (options.invalid) binding['aria-invalid'] = true
  return binding
}
