import type { JSX, Ref, ComponentChildren } from 'preact'
import styles from '@kamin/bridge-ui/Button.module.css'
import { buttonClass, type ButtonSize, type ButtonTone } from '@kamin/bridge-ui/button'

interface Props extends Omit<JSX.IntrinsicElements['button'], 'ref' | 'class' | 'type'> {
  children?: ComponentChildren
  variant?: ButtonTone
  type?: 'button' | 'submit'
  disabled?: boolean
  /** Bare keeps native semantics and focus handling for custom geometry. */
  size?: ButtonSize
  'data-tooltip'?: string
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
export function Button({ children, variant = 'secondary', type = 'button', disabled, onClick, icon, title, buttonRef, class: extra, headerLabel, size, ...attributes }: Props): JSX.Element {
  const iconLabel = size === 'icon' && !attributes['aria-labelledby'] ? title : undefined
  const classes = headerLabel ? [styles.bare, 'header-btn'] : [buttonClass(variant, size)]
  return (
    <button
      {...attributes}
      ref={buttonRef}
      data-tooltip={attributes['data-tooltip'] ?? headerLabel}
      aria-label={attributes['aria-label'] ?? headerLabel ?? iconLabel}
      type={type}
      disabled={disabled}
      onClick={onClick}
      title={title}
      class={[...classes, extra].filter(Boolean).join(' ')}
    >
      {icon ? <i class={`fas ${icon} ${styles.icon}`} aria-hidden="true" /> : null}
      {children}
    </button>
  )
}
