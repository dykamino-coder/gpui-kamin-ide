import { cloneElement, isValidElement, type JSX, type ComponentChildren, type Ref, type VNode } from 'preact'
import { useId } from 'preact/hooks'
import styles from '@kamin/bridge-ui/Field.module.css'
import { bindField, type FieldBinding } from '@kamin/bridge-ui/field'
export type { FieldBinding }

interface Props {
  htmlFor?: string
  label: ComponentChildren
  /** Renders a required marker after the label. */
  required?: boolean
  /** Help text under the input (hidden when `error` is set). */
  hint?: ComponentChildren
  /** Error text under the input — replaces the hint and colors red. */
  error?: ComponentChildren
  children: ComponentChildren | ((control: FieldBinding) => JSX.Element)
}

type ControlProps = JSX.IntrinsicElements['input']

/** A single input inherits the label and any current message. Compound
 *  controls use the render callback to put those attributes on their focus
 *  target. Required remains descriptive; form validation belongs to the caller. */
export function Field({ htmlFor, label, required, hint, error, children }: Props): JSX.Element {
  const unique = useId()
  const message = error || hint
  let target: JSX.IntrinsicElements['label']['htmlFor'] = htmlFor
  const binding = bindField(htmlFor || unique, {
    message: message ? unique + '-message' : undefined, required, invalid: !!error,
  })
  if (typeof children === 'function') {
    target = binding.id
    children = children(binding)
  } else if (isValidElement(children) &&
      (children.type === ChoiceInput || children.type === TextInput || children.type === TextArea || children.type === Select ||
       children.type === 'input' || children.type === 'select' || children.type === 'textarea')) {
    const control = children as VNode<ControlProps>
    const props = control.props
    target = props.id || binding.id
    const linked = [props['aria-describedby'], binding['aria-describedby']].filter(Boolean).join(' ')
    const check = control.type === 'input' && props.type === 'checkbox'
    children = cloneElement(control, {
      ...binding, id: target,
      ...(linked && { 'aria-describedby': linked }),
      ...(check && !props.class && !props.className && { class: styles.checkbox }),
    })
  }
  const title = <>{label}{required && <span class={styles.required} aria-hidden="true">*</span>}</>
  return (
    <div data-field="" class={styles.field}>
      {target ? <label htmlFor={target} class={styles.label}>{title}</label> : <span class={styles.label}>{title}</span>}
      {children}
      {message ? <span id={binding['aria-describedby']} class={error ? styles.error : styles.hint}>{message}</span> : null}
    </div>
  )
}

/** Single-line field control with the same type and event surface as an input. */
export function TextInput({ inputRef, compact, ...props }: JSX.IntrinsicElements['input'] & { inputRef?: Ref<HTMLInputElement>; compact?: boolean }): JSX.Element {
  return <input ref={inputRef} {...props} class={[styles.input, compact && styles.compact, props.class].filter(Boolean).join(' ')} />
}

/** Multiline input shares focus, contrast and error treatment with TextInput. */
export function TextArea(props: JSX.IntrinsicElements['textarea']): JSX.Element {
  return <textarea {...props} class={[styles.input, props.class].filter(Boolean).join(' ')} />
}

/** Native menu and keyboard handling, with the same focus and height as text fields. */
export function Select({ compact, options, children, ...props }: JSX.IntrinsicElements['select'] & {
  compact?: boolean
  options?: readonly { value: string; label: string }[]
}): JSX.Element {
  return (
    <select {...props} class={[styles.input, compact && styles.compact, props.class].filter(Boolean).join(' ')}>
      {options?.map(({ value, label }) => <option key={value} value={value}>{label}</option>) ?? children}
    </select>
  )
}

type ChoiceProps = Omit<ControlProps, 'type' | 'role' | 'ref' | 'indeterminate'> & {
  type?: 'radio' | 'checkbox'
  mixed?: boolean
  /** A surrounding label paints a custom mark, e.g. a numbered answer. */
  customMark?: boolean
}

/** Preserve native selection, Space and radio-group focus. A partial group is
 *  a DOM property, independent from the value that is sent on submission. */
export function ChoiceInput({ type = 'checkbox', mixed, customMark, ...props }: ChoiceProps): JSX.Element {
  const update = (box: HTMLInputElement | null) => { if (box) box.indeterminate = !!mixed }
  const choice = type === 'checkbox' ? { type, ref: update } : { type }
  const classes = customMark ? props.class : [styles.checkbox, props.class].filter(Boolean).join(' ')
  return <input {...props} {...choice} class={classes} />
}
