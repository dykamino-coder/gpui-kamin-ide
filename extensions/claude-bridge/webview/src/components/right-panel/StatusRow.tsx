import type { ComponentChildren, JSX } from 'preact'
import styles from './StatusRow.module.css'
import { STATUS_STYLES, type Status } from './status-styles'

interface StatusRowProps {
  status: Status
  label: string | undefined
  /** Shown in place of a missing label. */
  empty: string
  tip?: string | undefined
  children?: ComponentChildren
}

/** One step of the plan or of the to-do list: its sign and text. */
export function StatusRow({ status, label, empty, tip, children }: StatusRowProps): JSX.Element {
  const { icon, accent, name, over } = STATUS_STYLES[status] ?? STATUS_STYLES.pending
  const kind = status === 'in_progress' ? styles.now : over ? styles.over : ''
  return (
    <div data-tooltip={tip || undefined} class={`${styles.row} ${kind}`}>
      <i class={`${icon} ${styles.sign}`} role="img" aria-label={name} style={`color:${accent}`} />
      <div class={styles.text}>
        {label || <span class={styles.none}>{empty}</span>}
        {children}
      </div>
    </div>
  )
}
