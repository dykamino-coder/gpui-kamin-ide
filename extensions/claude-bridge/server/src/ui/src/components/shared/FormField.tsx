// One label and feedback target for dashboard settings, sign-in and dialogs.
import type { JSX } from 'preact'
import { bindField, selectField, type SelectList } from '@kamin/bridge-ui/field'
import { field } from './controls'

type SelectProps = JSX.IntrinsicElements['select'] & SelectList

export function Select({ compact, options, ...props }: SelectProps) {
  const menu = selectField({ compact, options }, ({ value, label, disabled }) => (
    <option key={value} value={value} disabled={disabled}>
      {label}
    </option>
  ))
  return <select {...props} {...menu} />
}

interface Props {
  id: string
  label: string
  value: string
  onEdit: (value: string) => void
  dirty?: boolean
  required?: boolean
  describe?: string
  error?: string
  autoFocus?: boolean
  autoComplete?: 'off' | 'username' | 'current-password'
  placeholder?: string
  disabled?: boolean
}
type Kind =
  | { type?: 'text' | 'password' | 'url' }
  | { type: 'number'; min: number; step: number }
  | { type: 'select'; options: readonly string[] }
  | { type: 'textarea'; rows: number }

function inputKind(props: Exclude<Kind, { type: 'select' | 'textarea' }>) {
  if (props.type === 'number') return { type: props.type, min: props.min, step: props.step }
  if (props.type === 'password') return { type: props.type }
  if (props.type === 'url') return { type: props.type }
  return { type: 'text' as const }
}

export function FormField(props: Props & Kind) {
  const { id, label, describe, error, required, onEdit, dirty, value, disabled, autoFocus, autoComplete, placeholder } =
    props
  const message = error ? id + '-error' : describe
  const control = {
    ...bindField(id, { message, required, invalid: !!error }),
    class: field.input,
    'data-dirty': dirty || undefined,
    disabled,
    autoFocus,
    value,
  }
  const edit = (event: { currentTarget: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement }) =>
    onEdit(event.currentTarget.value)
  return (
    <div class={field.field}>
      <label class={field.label} for={id}>
        {label}
      </label>
      {props.type === 'select' ? (
        <Select {...control} onChange={edit} options={props.options} />
      ) : props.type === 'textarea' ? (
        <textarea {...control} rows={props.rows} placeholder={placeholder} onInput={edit} />
      ) : (
        <input
          {...control}
          {...inputKind(props)}
          autoComplete={autoComplete}
          placeholder={placeholder}
          onInput={edit}
        />
      )}
      {error && (
        <span id={message} class={field.error} role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
