import type { JSX, Ref, ComponentChildren } from 'preact'
import styles from '@kamin/bridge-ui/Button.module.css'

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost'

interface Props extends Omit<JSX.IntrinsicElements['button'], 'ref' | 'class' | 'type' | 'onClick'> {
  children: ComponentChildren
  variant?: Variant
  type?: 'button' | 'submit'
  disabled?: boolean
  onClick?: () => void
  /** FontAwesome class WITHOUT the `fa-` prefix, e.g. 'fa-plus'. */
  icon?: string
  title?: string
  buttonRef?: Ref<HTMLButtonElement>
  class?: string
  /** Header/menu presentation with one name for pointer and keyboard users. */
  headerLabel?: string
}

/** The one button hierarchy: primary (affirmative) / secondary (neutral) /
 *  danger (subtle destructive) / ghost (tertiary). Replaces the per-form
 *  hand-rolled button chrome that drifted across the app. */
export function Button({ children, variant = 'secondary', type = 'button', disabled, onClick, icon, title, buttonRef, class: extra, headerLabel, ...attributes }: Props): JSX.Element {
  return (
    <button
      {...attributes}
      ref={buttonRef}
      data-tooltip={headerLabel}
      aria-label={attributes['aria-label'] ?? headerLabel}
      type={type}
      disabled={disabled}
      onClick={onClick}
      title={title}
      class={[headerLabel ? 'header-btn' : styles.btn, !headerLabel && styles[variant], extra].filter(Boolean).join(' ')}
    >
      {icon ? <i class={`fas ${icon} ${styles.icon}`} aria-hidden="true" /> : null}
      {children}
    </button>
  )
}
