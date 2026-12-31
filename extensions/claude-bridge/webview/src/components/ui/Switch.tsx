import type { JSX, ComponentChildren } from 'preact'
import { useId } from 'preact/hooks'
import { switchButton } from '@kamin/bridge-ui/switch'
import { Button } from './Button'
import styles from './Switch.module.css'

interface Props {
  checked: boolean
  onChange: (v: boolean) => void
  /** Primary label — the switch's accessible name. */
  label: ComponentChildren
  /** Optional secondary line under the label. */
  description?: ComponentChildren
  disabled?: boolean
  inline?: boolean
  tooltip?: string
}

/** The row is one hit target. Read the description as help, not as part
 *  of the name every time the checked state changes. */
export function Switch({ checked, onChange, label, description, disabled, inline, tooltip }: Props): JSX.Element {
  const id = useId()
  const help = description ? id + '-help' : undefined
  return (
    <Button
      {...switchButton(checked, !!disabled, onChange)}
      size="bare"
      data-tooltip={tooltip}
      aria-labelledby={id}
      aria-describedby={help}
      class={[styles.row, inline && styles.inline].filter(Boolean).join(' ')}
    >
      <span class="ade-track" aria-hidden="true" />
      <span class={styles.body}>
        <span id={id} class={styles.label}>{label}</span>
        {description ? <span id={help} class={styles.desc}>{description}</span> : null}
      </span>
    </Button>
  )
}
