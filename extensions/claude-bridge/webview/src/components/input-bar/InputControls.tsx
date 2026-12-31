import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { PermissionsDropdown } from '../dropdown/PermissionsDropdown'
import { ModelDropdown } from '../dropdown/ModelDropdown'
import styles from './InputControls.module.css'

/** Present while the running turn accepts a clarification of the draft. */
export interface SteerAction {
  ready: boolean
  run: () => void
}

// The clarification action lives in the free middle of this always-present
// row. A separate hint row under the controls appeared and vanished with every
// turn and made the whole input jump.
export function InputControls({ steer }: { steer?: SteerAction }): JSX.Element {
  return (
    <div class={`input-controls ${styles.controls}`} id="input-controls">
      <PermissionsDropdown />
      <span class={`input-controls-spacer ${styles.middle}`}>
        {steer && (
          <Button variant="ghost"
            class={styles.steer}
            disabled={!steer.ready}
            aria-keyshortcuts="Alt+M"
            aria-label="Clarify current turn (Alt+M)"
            title={
              steer.ready
                ? 'Send the draft into the running turn (Alt+M)'
                : 'Type a clarification, then press Alt+M to send it into the running turn'
            }
            onClick={steer.run}
          >
            <span>Alt+M</span>
            <span class={styles.detail}> · Clarify</span>
            <span class={styles.full}> current turn</span>
          </Button>
        )}
      </span>
      <ModelDropdown />
    </div>
  )
}
