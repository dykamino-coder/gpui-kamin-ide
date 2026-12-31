// Neutral metadata. Only an explicitly chosen colour belongs to a tag.
import type { ComponentChildren } from 'preact'
import styles from './DetailTag.module.css'

interface Props {
  children: ComponentChildren
  icon?: string
  tooltip?: string
  color?: string
}

export function DetailTag({ children, icon, tooltip, color }: Props) {
  return (
    <span class={styles.tag} data-tooltip={tooltip} style={color ? { color } : undefined}>
      {icon && <i class={'fas ' + icon} aria-hidden="true" />}{children}
    </span>
  )
}
