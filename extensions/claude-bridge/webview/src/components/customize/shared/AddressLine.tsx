import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { copyWithFeedback } from '../../../lib/clipboard'
import styles from './AddressLine.module.css'

/** What tells two long addresses apart is mostly at their end. */
const TAIL = 14

interface Props {
  icon: string
  /** What the address is of, for the tooltip and a screen reader. */
  label: string
  value: string
  /** Missing where there is nothing to open it with. */
  onOpen?: () => void
}

/** A quiet line with a folder or an address: shortened in its middle, copied by a click. */
export function AddressLine({ icon, label, value, onOpen }: Props): JSX.Element {
  return (
    <div class={styles.line}>
      <Button size="bare" class={styles.value} title={`${label}: ${value}\nClick to copy`} aria-label={`Copy ${label.toLowerCase()}: ${value}`}
        onClick={() => void copyWithFeedback(value, 'Copied')}>
        <i class={`fas ${icon}`} aria-hidden="true" />
        <span class={styles.head}>{value.slice(0, -TAIL)}</span>
        <span class={styles.tail}>{value.slice(-TAIL)}</span>
      </Button>
      {onOpen && <Button size="icon" variant="ghost" title="Open the folder" aria-label={`Open ${label.toLowerCase()}`} onClick={onOpen}>
        <i class="fas fa-arrow-up-right-from-square" aria-hidden="true" />
      </Button>}
    </div>
  )
}
