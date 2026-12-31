import { action } from '../shared/controls'
import { CONSOLE_SHELL } from '@kamin/bridge-contracts/dashboard-engines'
import styles from './Terminal.module.css'

/** The console's plain shell, a group apart from the per-engine commands. */
export function ShellGroup({ disabled, onOpen }: { disabled: boolean; onOpen: () => void }) {
  return (
    <div role="group" aria-label="Server shell" class={styles.engineSwitch}>
      <button type="button" class={action.compact} disabled={disabled} onClick={onOpen}>
        <i class={CONSOLE_SHELL.icon} aria-hidden="true" />
        {CONSOLE_SHELL.label}
      </button>
    </div>
  )
}
