import { action } from '../shared/controls'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { refreshEngineSnapshots } from '../../signals/engines'
import { EngineCard } from '../dashboard/EngineCard'
import styles from './Terminal.module.css'

/** The engine's account beside its console, after an account command. */
export function ConsoleAccount(props: { engine: DashboardEngine; error: string; onClose: () => void }) {
  const { engine, error, onClose } = props
  return (
    <div class={styles.accountPanel}>
      <button type="button" class={action.compact} onClick={onClose}>
        <i class="fa-solid fa-xmark" aria-hidden="true" /> Close account
      </button>
      {error && <p role="alert">{error}</p>}
      <EngineCard engine={engine} refresh={() => refreshEngineSnapshots(true, engine.id).then(() => {})} />
    </div>
  )
}
