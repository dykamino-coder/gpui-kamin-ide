import { cloneElement, isValidElement, type JSX, type ComponentChildren, type Ref, type VNode } from 'preact'
import { useId } from 'preact/hooks'
import styles from '@kamin/bridge-ui/Field.module.css'

interface Props {
  htmlFor?: string
  label: string
  /** Renders a required marker after the label. */
  required?: boolean
  /** Help text under the input (hidden when `error` is set). */
  hint?: ComponentChildren
  /** Error text under the input — replaces the hint and colors red. */
  error?: ComponentChildren
  children: ComponentChildren
}

/** Label + required + hint/error scaffold around any input. One source of truth
 *  for form-field chrome so Settings, MCP and Hook forms stop each redefining it.
 *  The `*` marker is a visual affordance (aria-hidden) — required semantics ride
 *  on the wrapped input's own `required`/`aria-required` when the caller sets it. */
export function Field({ htmlFor, label, required, hint, error, children }: Props): JSX.Element {
  const unique = useId()
  if (isValidElement(children) &&
      (children.type === TextInput || children.type === TextArea || children.type === Select ||
       children.type === 'input' || children.type === 'select' || children.type === 'textarea')) {
    const control = children as VNode<{ id?: string; type?: string; class?: string; className?: string }>
    htmlFor = control.props.id ?? htmlFor ?? unique
    const nativeCheck = control.type === 'input' && control.props.type === 'checkbox'
    const styled = nativeCheck && !control.props.class && !control.props.className
    children = cloneElement(control, styled ? { id: htmlFor, class: styles.checkbox } : { id: htmlFor })
  }
  return (
    <div class={styles.field}>
      <label htmlFor={htmlFor} class={styles.label}>
        {label}{required ? <span class={styles.required} aria-hidden="true">*</span> : null}
      </label>
      {children}
      {error ? <span class={styles.error}>{error}</span> : hint ? <span class={styles.hint}>{hint}</span> : null}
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
