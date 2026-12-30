// Share the same button shapes between Preact, the workspace bootstrap and DOM menus.
import styles from './Button.module.css'

export type ButtonTone = 'primary' | 'secondary' | 'danger' | 'ghost'
export type ButtonSize = 'compact' | 'icon' | 'bare'

export function buttonClass(tone: ButtonTone, size?: ButtonSize): string {
  if (size === 'bare') return styles.bare
  const shape = size === 'icon' ? styles.iconButton : size === 'compact' ? styles.compact : undefined
  return [styles.btn, styles[tone], shape].filter(Boolean).join(' ')
}

export function domButton(page: Document, tone: ButtonTone, size?: ButtonSize): HTMLButtonElement {
  const control = page.createElement('button')
  control.type = 'button'
  control.className = buttonClass(tone, size)
  return control
}
