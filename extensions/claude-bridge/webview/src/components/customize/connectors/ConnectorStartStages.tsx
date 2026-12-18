import type { JSX } from 'preact'
import type { McpStartStage } from '@kamin/bridge-contracts/types'
import styles from './ConnectorStartStages.module.css'

interface Props {
  stages?: readonly McpStartStage[]
}

const LABEL: Record<McpStartStage['stage'], string> = {
  spawn: 'Process',
  connect: 'Connection',
  revision: 'Protocol',
  tools: 'Tool list',
  register: 'Bridge server',
  publish: 'Engine',
}

const ICON: Record<McpStartStage['outcome'], string> = {
  ok: 'fa-check',
  failed: 'fa-times',
  running: 'fa-circle-notch',
  pending: 'fa-minus',
  skipped: 'fa-minus',
}

/** The stages of the server's last start: where it stopped, and why. */
export function ConnectorStartStages({ stages }: Props): JSX.Element | null {
  if (!stages?.length) return null
  return (
    <div class={styles.stages} aria-label="Start stages">
      {stages.filter((item) => item.outcome !== 'skipped' || item.detail).map((item) => (
        <div key={item.stage} class={`${styles.stage} ${styles[item.outcome]}`} data-stage={item.stage} data-outcome={item.outcome}>
          <i class={`fas ${ICON[item.outcome]} ${styles.icon}`} aria-hidden="true" />
          <span class={styles.label}>{LABEL[item.stage]}</span>
          <span class={styles.detail}>
            {item.detail ?? (item.outcome === 'pending' ? 'not reached' : item.outcome)}
          </span>
        </div>
      ))}
    </div>
  )
}