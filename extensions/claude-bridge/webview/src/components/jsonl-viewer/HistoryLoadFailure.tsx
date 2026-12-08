import type { JSX } from 'preact'
import { Button } from '../ui/Button'
import styles from './JsonlViewer.module.css'

/** A chat whose history really did not arrive. The action is the product's
 *  secondary button: the bare `<button class="btn …">` this replaced matched no
 *  stylesheet and rendered as the browser's default control. */
export function HistoryLoadFailure({ reason, unknownTab, onAction }: {
  reason: string
  unknownTab: boolean
  onAction: () => void
}): JSX.Element {
  return (
    <div class={styles.empty} role="alert">
      <i class="fas fa-triangle-exclamation" style="font-size:28px;color:var(--text-muted)" />
      <span style="color:var(--text-muted);font-size: var(--fs-md);font-weight:500">History not loaded</span>
      <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:280px;line-height:1.5">
        {reason}
      </span>
      <Button icon={unknownTab ? 'fa-xmark' : 'fa-rotate'} onClick={onAction}>
        {unknownTab ? 'Close' : 'Retry'}
      </Button>
    </div>
  )
}
